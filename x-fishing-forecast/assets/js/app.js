(function () {
  'use strict';

  const APP_ID = 'x-fishing-forecast-app';
  const NOAA_STATION_URL = 'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions';

  const state = {
    stationCache: null,
    selectedDate: new Date(),
    location: null,
    displayLocation: 'Not set',
    confidenceNotes: []
  };

  function init() {
    const root = document.getElementById(APP_ID);
    if (!root) return;

    root.innerHTML = renderSkeleton();
    root.classList.add('xff-app');

    bindUi(root);
    setDateInput(root, state.selectedDate);
  }

  function bindUi(root) {
    const geoBtn = root.querySelector('[data-xff-geo]');
    const searchBtn = root.querySelector('[data-xff-search]');
    const searchInput = root.querySelector('[data-xff-location-input]');
    const dateInput = root.querySelector('[data-xff-date]');

    geoBtn.addEventListener('click', function () {
      getCurrentLocation().then((loc) => runForecast(root, loc, 'Current Location')).catch((err) => {
        setError(root, 'Unable to get your location. Please try manual search.');
        console.error('Geolocation error:', err);
      });
    });

    searchBtn.addEventListener('click', function () {
      const q = searchInput.value.trim();
      if (!q) {
        setError(root, 'Enter a ZIP code, city, or city/state.');
        return;
      }
      forwardGeocode(q).then((loc) => runForecast(root, loc, loc.name || q)).catch((err) => {
        setError(root, 'Location search failed. Please try another location.');
        console.error('Geocoding error:', err);
      });
    });

    dateInput.addEventListener('change', function () {
      const parsed = new Date(this.value + 'T12:00:00');
      if (!Number.isNaN(parsed.getTime())) {
        state.selectedDate = parsed;
        if (state.location) {
          runForecast(root, state.location, state.displayLocation);
        }
      }
    });
  }

  async function runForecast(root, location, displayName) {
    clearError(root);
    setLoading(root, true);
    state.location = location;
    state.displayLocation = displayName || 'Current Location';
    state.confidenceNotes = [];

    try {
      const [weather, tideBundle, waterTempBundle] = await Promise.all([
        fetchWeather(location.lat, location.lon),
        fetchTides(location.lat, location.lon, state.selectedDate),
        fetchWaterTemperature(location.lat, location.lon)
      ]);

      const astronomy = buildAstronomyData(location.lat, location.lon, state.selectedDate);
      const dayHourly = pickHourlyForDate(weather.hourly, state.selectedDate);
      const weatherSummary = buildWeatherSummary(dayHourly);
      const tideSummary = buildTideSummary(tideBundle, state.selectedDate);
      const calendar = buildSevenDayCalendar(weather.hourly, location, tideBundle, waterTempBundle);

      const layers = scoreLayers({ astronomy, dayHourly, tideBundle, waterTempBundle });
      const aggregate = weightedScore(layers);
      const confidence = buildConfidence({ location, weather, tideBundle, waterTempBundle });

      renderResults(root, {
        displayName: state.displayLocation,
        location,
        astronomy,
        layers,
        aggregate,
        confidence,
        calendar,
        weatherSummary,
        tideSummary
      });
    } catch (err) {
      setError(root, 'Forecast unavailable right now. Please retry in a moment.');
      console.error('Forecast generation error:', err);
    } finally {
      setLoading(root, false);
    }
  }

  function renderResults(root, data) {
    root.querySelector('[data-xff-location-value]').textContent = data.displayName;
    root.querySelector('[data-xff-score]').textContent = data.aggregate.score.toFixed(1);
    root.querySelector('[data-xff-rating]').textContent = data.aggregate.label;
    root.querySelector('[data-xff-rating]').className = 'xff-badge xff-badge-' + data.aggregate.label.toLowerCase();

    root.querySelector('[data-xff-major]').innerHTML = buildList(data.astronomy.majorWindows);
    root.querySelector('[data-xff-minor]').innerHTML = buildList(data.astronomy.minorWindows);

    root.querySelector('[data-xff-sun]').innerHTML = `
      <li>Sunrise: ${fmtTime(data.astronomy.sunrise)}</li>
      <li>Sunset: ${fmtTime(data.astronomy.sunset)}</li>
      <li>Dawn boost: ${data.layers.astronomy.dawnDuskBoost.toFixed(1)} / 2.0</li>`;

    root.querySelector('[data-xff-moon]').innerHTML = `
      <li>Moonrise: ${fmtTime(data.astronomy.moonrise)}</li>
      <li>Moonset: ${fmtTime(data.astronomy.moonset)}</li>
      <li>Phase: ${data.astronomy.phaseLabel} (${Math.round(data.astronomy.illumination * 100)}% illuminated)</li>`;

    root.querySelector('[data-xff-confidence]').innerHTML = `
      <strong>${data.confidence.label} (${data.confidence.score}/100)</strong>
      <div class="xff-muted">${data.confidence.message}</div>`;

    root.querySelector('[data-xff-calendar]').innerHTML = data.calendar.map((d) =>
      `<div class="xff-day"><span>${d.label}</span><strong>${d.score.toFixed(1)} ${d.rating}</strong></div>`
    ).join('');

    root.querySelector('[data-xff-weather]').innerHTML = renderWeatherSummary(data.weatherSummary);

    const tideCard = root.querySelector('[data-xff-tide-card]');
    if (data.tideSummary && data.tideSummary.available) {
      tideCard.hidden = false;
      root.querySelector('[data-xff-tide]').innerHTML = renderTideSummary(data.tideSummary);
    } else {
      tideCard.hidden = true;
      root.querySelector('[data-xff-tide]').innerHTML = '';
    }
  }


  function buildWeatherSummary(dayHourly) {
    if (!dayHourly.length) {
      return {
        temperature: null,
        windSpeed: null,
        windGusts: null,
        cloudCover: null,
        precipitation: null,
        pressure: null
      };
    }

    const avg = avgHourly(dayHourly);
    return {
      temperature: avg.temperature_2m,
      windSpeed: avg.wind_speed_10m,
      windGusts: avg.wind_gusts_10m,
      cloudCover: avg.cloud_cover,
      precipitation: avg.precipitation,
      pressure: avg.pressure_msl
    };
  }

  function buildTideSummary(tideBundle, selectedDate) {
    if (!tideBundle || !tideBundle.station || !tideBundle.predictions || !tideBundle.predictions.length) {
      return { available: false };
    }

    const events = tideBundle.predictions.map((p) => ({
      type: p.type,
      at: parseNoaaTime(p.t),
      value: p.v
    })).filter((e) => e.at);

    if (!events.length) {
      return { available: false };
    }

    const stationDistanceMiles = Number.isFinite(tideBundle.stationDistanceKm)
      ? kmToMiles(tideBundle.stationDistanceKm)
      : null;

    const now = new Date();
    const isToday = selectedDate.toDateString() === now.toDateString();
    const reference = isToday ? now : new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate(), 0, 0, 0, 0);

    const nextHigh = events.find((e) => e.type === 'H' && e.at >= reference) || events.find((e) => e.type === 'H');
    const nextLow = events.find((e) => e.type === 'L' && e.at >= reference) || events.find((e) => e.type === 'L');

    return {
      available: true,
      stationName: tideBundle.station.name || 'NOAA Station',
      stationDistanceMiles,
      nextHigh,
      nextLow,
      status: deriveTideStatus(events, reference)
    };
  }

  function deriveTideStatus(events, reference) {
    const next = events.find((e) => e.at >= reference);
    if (!next) return null;

    const mins = (next.at.getTime() - reference.getTime()) / 60000;
    if (mins <= 45) return 'Near tide change';
    if (next.type === 'H') return 'Incoming';
    if (next.type === 'L') return 'Outgoing';
    return null;
  }

  function renderWeatherSummary(summary) {
    return [
      `<li>Temperature: ${fmtNumber(summary.temperature, 1, '°F')}</li>`,
      `<li>Wind Speed: ${fmtNumber(summary.windSpeed, 1, ' mph')}</li>`,
      `<li>Wind Gusts: ${fmtNumber(summary.windGusts, 1, ' mph')}</li>`,
      `<li>Cloud Cover: ${fmtNumber(summary.cloudCover, 0, '%')}</li>`,
      `<li>Precipitation: ${fmtNumber(summary.precipitation, 2, ' in')}</li>`,
      `<li>Pressure: ${fmtNumber(summary.pressure, 1, ' hPa')}</li>`
    ].join('');
  }

  function renderTideSummary(summary) {
    const rows = [
      `<li>Nearest station: ${summary.stationName}</li>`,
      `<li>Station distance: ${fmtNumber(summary.stationDistanceMiles, 1, ' mi')}</li>`,
      `<li>Next high tide: ${summary.nextHigh ? fmtTime(summary.nextHigh.at) : 'Not available'}</li>`,
      `<li>Next low tide: ${summary.nextLow ? fmtTime(summary.nextLow.at) : 'Not available'}</li>`
    ];

    if (summary.status) {
      rows.push(`<li>Status: ${summary.status}</li>`);
    }

    return rows.join('');
  }

  function scoreLayers({ astronomy, dayHourly, tideBundle, waterTempBundle }) {
    const astroBase = 4.2 + astronomy.majorWindows.length * 1.1 + astronomy.minorWindows.length * 0.5;
    const phaseBoost = astronomy.phaseFactor * 1.2;
    const dawnDuskBoost = astronomy.dawnInfluence * 2;
    const astronomyScore = clamp(astroBase + phaseBoost + dawnDuskBoost, 0, 10);

    let weatherScore = 6;
    if (dayHourly.length) {
      const avg = avgHourly(dayHourly);
      weatherScore = 10;
      weatherScore -= penaltyRange(avg.wind_speed_10m, 8, 22, 2.2);
      weatherScore -= penaltyRange(avg.wind_gusts_10m, 15, 30, 1.4);
      weatherScore -= penaltyRange(avg.precipitation, 0.2, 2, 2.2);
      weatherScore += bandBonus(avg.cloud_cover, 25, 75, 0.9);
      weatherScore += bandBonus(avg.pressure_msl, 1010, 1025, 0.9);
      weatherScore += tempTrendBonus(dayHourly);
      weatherScore = clamp(weatherScore, 0, 10);
    } else {
      state.confidenceNotes.push('Hourly weather data missing for selected date.');
    }

    let tideScore = null;
    if (tideBundle && tideBundle.predictions && tideBundle.predictions.length) {
      const swings = countTideDirectionChanges(tideBundle.predictions);
      tideScore = clamp(4.8 + swings * 1.7, 0, 10);
    }

    let waterTempScore = null;
    if (waterTempBundle && waterTempBundle.reliable) {
      waterTempScore = clamp(6 + waterTempBundle.qualityBoost, 0, 10);
    }

    return {
      astronomy: { score: astronomyScore, dawnDuskBoost },
      weather: { score: weatherScore },
      tide: tideScore !== null ? { score: tideScore } : null,
      waterTemp: waterTempScore !== null ? { score: waterTempScore } : null,
      isCoastal: Boolean(tideBundle && tideBundle.station)
    };
  }

  function weightedScore(layers) {
    let weights;
    if (layers.isCoastal && layers.tide && layers.waterTemp) {
      weights = { astronomy: 0.30, weather: 0.25, tide: 0.25, waterTemp: 0.20 };
    } else if (layers.isCoastal && layers.tide) {
      weights = { astronomy: 0.35, weather: 0.30, tide: 0.35 };
    } else if (layers.waterTemp) {
      weights = { astronomy: 0.35, weather: 0.40, waterTemp: 0.25 };
    } else {
      weights = { astronomy: 0.45, weather: 0.55 };
    }

    const available = Object.keys(weights).filter((k) => layers[k]);
    const totalWeight = available.reduce((sum, key) => sum + weights[key], 0);

    const score = available.reduce((sum, key) => {
      return sum + (layers[key].score * (weights[key] / totalWeight));
    }, 0);

    const rounded = clamp(score, 0, 10);
    return { score: rounded, label: scoreLabel(rounded) };
  }

  function buildConfidence({ location, weather, tideBundle, waterTempBundle }) {
    let score = 90;
    const notes = [];

    if (!weather.hourly || !weather.hourly.time || weather.hourly.time.length < 24) {
      score -= 35;
      notes.push('Weather coverage is incomplete.');
    }
    if (location.source === 'geolocation') {
      score -= 5;
      notes.push('Using browser location accuracy.');
    }
    if (tideBundle && !tideBundle.station) {
      score -= 10;
      notes.push('No nearby NOAA tide station found.');
    }
    if (waterTempBundle && !waterTempBundle.reliable) {
      score -= 10;
      notes.push('Water temperature source not reliable enough.');
    }

    notes.push(...state.confidenceNotes);
    const bounded = clamp(score, 10, 100);
    const label = bounded >= 75 ? 'High' : (bounded >= 50 ? 'Medium' : 'Low');
    return {
      score: Math.round(bounded),
      label,
      message: notes.length ? notes.join(' ') : 'Strong data coverage for this forecast.'
    };
  }

  async function forwardGeocode(query) {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=5&language=en&format=json`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('Forward geocoding failed');
    const json = await res.json();
    if (!json.results || !json.results.length) throw new Error('No location results');

    const best = json.results[0];
    return {
      lat: best.latitude,
      lon: best.longitude,
      name: [best.name, best.admin1, best.country_code].filter(Boolean).join(', '),
      source: 'manual'
    };
  }

  function getCurrentLocation() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('Geolocation not supported'));
        return;
      }
      navigator.geolocation.getCurrentPosition((pos) => {
        resolve({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          source: 'geolocation'
        });
      }, reject, { enableHighAccuracy: true, timeout: 12000, maximumAge: 120000 });
    });
  }

  async function fetchWeather(lat, lon) {
    const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=temperature_2m,cloud_cover,precipitation,wind_speed_10m,wind_gusts_10m,pressure_msl&forecast_days=7&timezone=auto`;
    const res = await fetch(weatherUrl);
    if (!res.ok) throw new Error('Weather API error');
    return res.json();
  }

  async function fetchTides(lat, lon, date) {
    try {
      if (!state.stationCache) {
        const stationRes = await fetch(NOAA_STATION_URL);
        if (!stationRes.ok) throw new Error('Station list failed');
        const stationJson = await stationRes.json();
        state.stationCache = stationJson.stations || [];
      }

      const nearest = nearestStation(lat, lon, state.stationCache, 90);
      if (!nearest) return { station: null, predictions: [] };
      const stationDistanceKm = haversineKm(lat, lon, Number(nearest.lat), Number(nearest.lng));

      const day = formatNoaaDate(date);
      const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&application=x_fishing_forecast&begin_date=${day}&end_date=${day}&datum=MLLW&station=${nearest.id}&time_zone=lst_ldt&units=english&interval=hilo&format=json`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('Tide API failed');
      const json = await res.json();
      return { station: nearest, stationDistanceKm, predictions: json.predictions || [] };
    } catch (err) {
      console.error('Tide fetch warning:', err);
      return { station: null, predictions: [] };
    }
  }

  async function fetchWaterTemperature(lat, lon) {
    try {
      if (!state.stationCache) return { reliable: false };
      const nearest = nearestStation(lat, lon, state.stationCache, 50);
      if (!nearest) return { reliable: false };

      const today = formatNoaaDate(new Date());
      const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=water_temperature&application=x_fishing_forecast&begin_date=${today}&end_date=${today}&station=${nearest.id}&time_zone=gmt&units=english&format=json`;
      const res = await fetch(url);
      if (!res.ok) return { reliable: false };
      const json = await res.json();
      const rows = json.data || [];
      if (!rows.length) return { reliable: false };

      const latest = rows[rows.length - 1];
      const value = Number(latest.v);
      if (Number.isNaN(value)) return { reliable: false };

      const km = haversineKm(lat, lon, Number(nearest.lat), Number(nearest.lng));
      const recent = isWithinHours(latest.t, 24);
      const closeEnough = km <= 50;
      const reliable = recent && closeEnough;
      return {
        reliable,
        value,
        station: nearest,
        qualityBoost: reliable ? 2 - Math.min(km / 25, 1.5) : 0
      };
    } catch (err) {
      console.error('Water temperature warning:', err);
      return { reliable: false };
    }
  }

  function buildAstronomyData(lat, lon, date) {
    const s = MiniSunCalc.getTimes(date, lat, lon);
    const m = MiniSunCalc.getMoonTimes(date, lat, lon);
    const illum = MiniSunCalc.getMoonIllumination(date);

    const major = [m.rise, m.set].filter(Boolean).map((t) => `${fmtTime(t)} ± 60 min`);
    const minor = [s.sunrise, s.sunset].filter(Boolean).map((t) => `${fmtTime(t)} ± 45 min`);

    return {
      sunrise: s.sunrise,
      sunset: s.sunset,
      moonrise: m.rise,
      moonset: m.set,
      majorWindows: major,
      minorWindows: minor,
      illumination: illum.fraction,
      phaseLabel: phaseLabel(illum.phase),
      phaseFactor: 1 - Math.abs(0.5 - illum.phase),
      dawnInfluence: s.sunrise ? 1 : 0.5
    };
  }

  function buildSevenDayCalendar(hourly, location, tideBundle, waterTempBundle) {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      d.setHours(12, 0, 0, 0);
      const astronomy = buildAstronomyData(location.lat, location.lon, d);
      const dayHourly = pickHourlyForDate(hourly, d);
      const layers = scoreLayers({ astronomy, dayHourly, tideBundle, waterTempBundle });
      const agg = weightedScore(layers);
      days.push({ label: d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }), score: agg.score, rating: agg.label });
    }
    return days;
  }

  function pickHourlyForDate(hourly, date) {
    if (!hourly || !hourly.time) return [];
    const selectedDay = date.toISOString().slice(0, 10);
    const rows = [];
    for (let i = 0; i < hourly.time.length; i++) {
      if (hourly.time[i].slice(0, 10) === selectedDay) {
        rows.push({
          temperature_2m: Number(hourly.temperature_2m[i]),
          cloud_cover: Number(hourly.cloud_cover[i]),
          precipitation: Number(hourly.precipitation[i]),
          wind_speed_10m: Number(hourly.wind_speed_10m[i]),
          wind_gusts_10m: Number(hourly.wind_gusts_10m[i]),
          pressure_msl: Number(hourly.pressure_msl[i])
        });
      }
    }
    return rows;
  }

  function avgHourly(rows) {
    const keys = ['temperature_2m', 'cloud_cover', 'precipitation', 'wind_speed_10m', 'wind_gusts_10m', 'pressure_msl'];
    const out = {};
    keys.forEach((k) => {
      const vals = rows.map((r) => r[k]).filter((v) => Number.isFinite(v));
      out[k] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    });
    return out;
  }

  function tempTrendBonus(rows) {
    if (rows.length < 6) return 0;
    const first = rows[0].temperature_2m;
    const last = rows[rows.length - 1].temperature_2m;
    const diff = Math.abs(last - first);
    return diff >= 4 ? 0.7 : 0.2;
  }

  function countTideDirectionChanges(predictions) {
    if (predictions.length < 2) return 0;
    let changes = 0;
    for (let i = 1; i < predictions.length; i++) {
      if (predictions[i].type !== predictions[i - 1].type) changes++;
    }
    return changes;
  }

  function nearestStation(lat, lon, stations, maxKm) {
    let best = null;
    let bestKm = Infinity;
    stations.forEach((s) => {
      const km = haversineKm(lat, lon, Number(s.lat), Number(s.lng));
      if (km < bestKm) {
        best = s;
        bestKm = km;
      }
    });
    return bestKm <= maxKm ? best : null;
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const toRad = (deg) => deg * Math.PI / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function isWithinHours(dateString, hours) {
    const stamp = new Date(dateString + 'Z').getTime();
    if (Number.isNaN(stamp)) return false;
    return (Date.now() - stamp) <= hours * 3600000;
  }

  function renderSkeleton() {
    return `
      <div class="xff-row">
        <div class="xff-card">
          <h3 class="xff-heading">📍 Location</h3>
          <div class="xff-controls">
            <button class="xff-btn" data-xff-geo>Use My Location</button>
            <input class="xff-input" data-xff-location-input type="text" placeholder="ZIP code, city, or city/state">
            <button class="xff-btn xff-btn-secondary" data-xff-search>Search Location</button>
            <input class="xff-select" data-xff-date type="date">
            <div class="xff-muted">Current: <span data-xff-location-value>Not set</span></div>
            <div class="xff-error" data-xff-error hidden></div>
          </div>
        </div>

        <div class="xff-row xff-row-2">
          <div class="xff-card">
            <h3 class="xff-heading">🎣 Fishing Rating</h3>
            <div class="xff-score">
              <div class="xff-score-value" data-xff-score>--</div>
              <span class="xff-badge" data-xff-rating>Waiting</span>
            </div>
          </div>
          <div class="xff-card">
            <h3 class="xff-heading">📊 Confidence</h3>
            <div data-xff-confidence class="xff-muted">Run a forecast to view confidence.</div>
          </div>
        </div>

        <div class="xff-row xff-row-2">
          <div class="xff-card"><h3 class="xff-heading">⏰ Major Feeding Windows</h3><ul class="xff-list" data-xff-major><li class="xff-muted">Run forecast.</li></ul></div>
          <div class="xff-card"><h3 class="xff-heading">🐟 Minor Feeding Windows</h3><ul class="xff-list" data-xff-minor><li class="xff-muted">Run forecast.</li></ul></div>
        </div>

        <div class="xff-row xff-row-2">
          <div class="xff-card"><h3 class="xff-heading">🌅 Sunrise & Sunset</h3><ul class="xff-list" data-xff-sun></ul></div>
          <div class="xff-card"><h3 class="xff-heading">🌙 Moon Details</h3><ul class="xff-list" data-xff-moon></ul></div>
        </div>

        <div class="xff-row xff-row-2">
          <div class="xff-card"><h3 class="xff-heading">🌦 Weather Conditions</h3><ul class="xff-list" data-xff-weather><li class="xff-muted">Run forecast.</li></ul></div>
          <div class="xff-card" data-xff-tide-card hidden><h3 class="xff-heading">🌊 Tide Activity</h3><ul class="xff-list" data-xff-tide></ul></div>
        </div>

        <div class="xff-card">
          <h3 class="xff-heading">📅 7-Day Fishing Calendar</h3>
          <div class="xff-calendar" data-xff-calendar><div class="xff-muted">Run forecast.</div></div>
        </div>
      </div>`;
  }

  function setDateInput(root, d) {
    root.querySelector('[data-xff-date]').value = d.toISOString().slice(0, 10);
  }

  function setLoading(root, loading) {
    root.querySelectorAll('.xff-btn').forEach((el) => {
      el.disabled = loading;
      if (loading) el.dataset.originalText = el.textContent;
      el.textContent = loading ? 'Loading…' : (el.dataset.originalText || el.textContent);
    });
  }

  function setError(root, text) {
    const node = root.querySelector('[data-xff-error]');
    node.hidden = false;
    node.textContent = text;
  }

  function clearError(root) {
    const node = root.querySelector('[data-xff-error]');
    node.hidden = true;
    node.textContent = '';
  }

  function buildList(items) {
    if (!items || !items.length) return '<li class="xff-muted">No window available.</li>';
    return items.map((i) => `<li>${i}</li>`).join('');
  }

  function fmtTime(d) {
    if (!d) return 'N/A';
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function fmtNumber(value, digits, suffix) {
    if (!Number.isFinite(value)) return 'Not available';
    return `${value.toFixed(digits)}${suffix || ''}`;
  }

  function kmToMiles(km) {
    if (!Number.isFinite(km)) return null;
    return km * 0.621371;
  }

  function parseNoaaTime(value) {
    if (!value) return null;
    const normalized = value.replace(' ', 'T');
    const parsed = new Date(normalized);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function scoreLabel(score) {
    if (score >= 8) return 'Excellent';
    if (score >= 6) return 'Good';
    if (score >= 4) return 'Fair';
    return 'Poor';
  }

  function phaseLabel(phase) {
    if (phase < 0.03 || phase > 0.97) return 'New Moon';
    if (phase < 0.22) return 'Waxing Crescent';
    if (phase < 0.28) return 'First Quarter';
    if (phase < 0.47) return 'Waxing Gibbous';
    if (phase < 0.53) return 'Full Moon';
    if (phase < 0.72) return 'Waning Gibbous';
    if (phase < 0.78) return 'Last Quarter';
    return 'Waning Crescent';
  }

  function penaltyRange(value, softMax, hardMax, maxPenalty) {
    if (value <= softMax) return 0;
    if (value >= hardMax) return maxPenalty;
    return ((value - softMax) / (hardMax - softMax)) * maxPenalty;
  }

  function bandBonus(value, min, max, bonus) {
    return (value >= min && value <= max) ? bonus : -bonus * 0.4;
  }

  function clamp(num, min, max) {
    return Math.max(min, Math.min(max, num));
  }

  function formatNoaaDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}${m}${day}`;
  }

  const MiniSunCalc = (function () {
    const rad = Math.PI / 180;
    const dayMs = 86400000;
    const J1970 = 2440588;
    const J2000 = 2451545;
    const e = rad * 23.4397;

    function toJulian(date) { return date.valueOf() / dayMs - 0.5 + J1970; }
    function fromJulian(j) { return new Date((j + 0.5 - J1970) * dayMs); }
    function toDays(date) { return toJulian(date) - J2000; }
    function rightAscension(l, b) { return Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l)); }
    function declination(l, b) { return Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l)); }
    function solarMeanAnomaly(d) { return rad * (357.5291 + 0.98560028 * d); }
    function eclipticLongitude(M) {
      const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
      const P = rad * 102.9372;
      return M + C + P + Math.PI;
    }
    function sunCoords(d) {
      const M = solarMeanAnomaly(d);
      const L = eclipticLongitude(M);
      return { dec: declination(L, 0), ra: rightAscension(L, 0), M, L };
    }
    function siderealTime(d, lw) { return rad * (280.16 + 360.9856235 * d) - lw; }
    function azimuth(H, phi, dec) { return Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)); }
    function altitude(H, phi, dec) { return Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)); }
    function julianCycle(d, lw) { return Math.round(d - 0.0009 - lw / (2 * Math.PI)); }
    function approxTransit(Ht, lw, n) { return 0.0009 + (Ht + lw) / (2 * Math.PI) + n; }
    function solarTransitJ(ds, M, L) { return J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L); }
    function hourAngle(h, phi, d) { return Math.acos((Math.sin(h) - Math.sin(phi) * Math.sin(d)) / (Math.cos(phi) * Math.cos(d))); }
    function observerAngle(height) { return -2.076 * Math.sqrt(height) / 60; }
    function getSetJ(h, lw, phi, dec, n, M, L) {
      const w = hourAngle(h, phi, dec);
      const a = approxTransit(w, lw, n);
      return solarTransitJ(a, M, L);
    }

    function moonCoords(d) {
      const L = rad * (218.316 + 13.176396 * d);
      const M = rad * (134.963 + 13.064993 * d);
      const F = rad * (93.272 + 13.22935 * d);
      const l = L + rad * 6.289 * Math.sin(M);
      const b = rad * 5.128 * Math.sin(F);
      const dt = 385001 - 20905 * Math.cos(M);
      return { ra: rightAscension(l, b), dec: declination(l, b), dist: dt };
    }

    function getMoonPosition(date, lat, lng) {
      const lw = rad * -lng;
      const phi = rad * lat;
      const d = toDays(date);
      const c = moonCoords(d);
      const H = siderealTime(d, lw) - c.ra;
      let h = altitude(H, phi, c.dec);
      h += rad * 0.017 / Math.tan(h + rad * 10.26 / (h + rad * 5.10));
      return { azimuth: azimuth(H, phi, c.dec), altitude: h, distance: c.dist };
    }

    return {
      getTimes: function (date, lat, lng, height) {
        height = height || 0;
        const lw = rad * -lng;
        const phi = rad * lat;
        const dh = observerAngle(height);
        const d = toDays(date);
        const n = julianCycle(d, lw);
        const ds = approxTransit(0, lw, n);
        const c = sunCoords(ds);
        const Jnoon = solarTransitJ(ds, c.M, c.L);
        const h0 = (rad * -0.833) + dh;
        const Jset = getSetJ(h0, lw, phi, c.dec, n, c.M, c.L);
        const Jrise = Jnoon - (Jset - Jnoon);
        return { sunrise: fromJulian(Jrise), sunset: fromJulian(Jset), solarNoon: fromJulian(Jnoon) };
      },
      getMoonIllumination: function (date) {
        const d = toDays(date);
        const s = sunCoords(d);
        const m = moonCoords(d);
        const sdist = 149598000;
        const phi = Math.acos(Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra));
        const inc = Math.atan2(sdist * Math.sin(phi), m.dist - sdist * Math.cos(phi));
        const angle = Math.atan2(Math.cos(s.dec) * Math.sin(s.ra - m.ra), Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra));
        return { fraction: (1 + Math.cos(inc)) / 2, phase: 0.5 + 0.5 * inc * (angle < 0 ? -1 : 1) / Math.PI, angle };
      },
      getMoonTimes: function (date, lat, lng) {
        const hc = 0.133 * rad;
        let h0 = getMoonPosition(date, lat, lng).altitude - hc;
        let rise, set;
        for (let i = 1; i <= 24; i += 2) {
          const h1 = getMoonPosition(new Date(date.getFullYear(), date.getMonth(), date.getDate(), i), lat, lng).altitude - hc;
          const h2 = getMoonPosition(new Date(date.getFullYear(), date.getMonth(), date.getDate(), i + 1), lat, lng).altitude - hc;
          const a = (h0 + h2) / 2 - h1;
          const b = (h2 - h0) / 2;
          const xe = -b / (2 * a);
          const ye = (a * xe + b) * xe + h1;
          const d = b * b - 4 * a * h1;
          let roots = 0, x1 = 0, x2 = 0;
          if (d >= 0) {
            const dx = Math.sqrt(d) / (Math.abs(a) * 2);
            x1 = xe - dx;
            x2 = xe + dx;
            if (Math.abs(x1) <= 1) roots++;
            if (Math.abs(x2) <= 1) roots++;
            if (x1 < -1) x1 = x2;
          }
          if (roots === 1) {
            if (h0 < 0) rise = i + x1;
            else set = i + x1;
          } else if (roots === 2) {
            rise = i + (ye < 0 ? x2 : x1);
            set = i + (ye < 0 ? x1 : x2);
          }
          if (rise && set) break;
          h0 = h2;
        }
        const out = {};
        if (rise) out.rise = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, rise * 60);
        if (set) out.set = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, set * 60);
        return out;
      }
    };
  })();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
