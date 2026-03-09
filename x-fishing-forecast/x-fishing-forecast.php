<?php
/**
 * Plugin Name: X Fishing Forecast
 * Plugin URI: https://allfishers.com/
 * Description: Lightweight fishing forecast tool with location, astronomy, weather, tide, and confidence scoring.
 * Version: 1.0.1
 * Requires at least: 5.8
 * Requires PHP: 7.4
 * Author: X Fishing Forecast
 * License: GPL2+
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: x-fishing-forecast
 */

if (!defined('ABSPATH')) {
    exit;
}

final class X_Fishing_Forecast_Plugin {
    const VERSION = '1.0.1';
    const SLUG = 'x-fishing-forecast';

    public function __construct() {
        add_shortcode('xfishingforecast', [$this, 'render_shortcode']);
        add_action('wp_enqueue_scripts', [$this, 'register_assets']);
    }

    public function register_assets() {
        $base_url = plugin_dir_url(__FILE__);
        $base_path = plugin_dir_path(__FILE__);

        $css_version = file_exists($base_path . 'assets/css/style.css') ? (string) filemtime($base_path . 'assets/css/style.css') : self::VERSION;
        $js_version = file_exists($base_path . 'assets/js/app.js') ? (string) filemtime($base_path . 'assets/js/app.js') : self::VERSION;

        wp_register_style(
            self::SLUG,
            $base_url . 'assets/css/style.css',
            [],
            $css_version
        );

        wp_register_script(
            self::SLUG,
            $base_url . 'assets/js/app.js',
            [],
            $js_version,
            true
        );
    }

    public function render_shortcode() {
        wp_enqueue_style(self::SLUG);
        wp_enqueue_script(self::SLUG);

        ob_start();
        ?>
        <div id="x-fishing-forecast-app" class="xff-app-root"></div>
        <?php
        return ob_get_clean();
    }
}

new X_Fishing_Forecast_Plugin();
