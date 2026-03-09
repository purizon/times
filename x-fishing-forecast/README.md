# X Fishing Forecast (WordPress Plugin)

## File structure

```
x-fishing-forecast/
  x-fishing-forecast.php
  assets/
    css/
      style.css
    js/
      app.js
    images/
```

## Installation

1. Upload the `x-fishing-forecast` folder to `/wp-content/plugins/`.
2. In WordPress Admin, go to **Plugins** and activate **X Fishing Forecast**.
3. Add shortcode `[xfishingforecast]` to any page/post.
4. Publish and open the page.

## Notes

- No API keys required.
- Uses browser geolocation + manual forward geocoding.
- Does **not** use Open-Meteo reverse geocoding.


## Cache note

This plugin appends file-modification versions to CSS/JS assets so UI updates are visible immediately after plugin updates.
