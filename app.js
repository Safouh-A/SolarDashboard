/* ========================================
   SolarPulse — Application Logic
   ======================================== */

(function () {
    'use strict';

    // ==================== CONSTANTS ====================
    const OPEN_METEO_GEO = 'https://geocoding-api.open-meteo.com/v1/search';
    const OPEN_METEO_FORECAST = 'https://api.open-meteo.com/v1/forecast';
    const ISS_API = 'https://api.wheretheiss.at/v1/satellites/25544';
    // Crew data sourced from isstracker.pl/en/people-in-space (10 people in space)
    const ISS_CREW = [
        { name: 'Sergey Kud-Sverchkov', craft: 'ISS' },
        { name: 'Christopher Williams', craft: 'ISS' },
        { name: 'Jack Hathaway', craft: 'ISS' },
        { name: 'Sergey Mikayev', craft: 'ISS' },
        { name: 'Sophie Adenot', craft: 'ISS' },
        { name: 'Andrei Fedyaev', craft: 'ISS' },
        { name: 'Jessica Meir', craft: 'ISS' },
        { name: 'Zhang Lu', craft: 'CSS Tiangong' },
    ];
    const ISS_POLL_MS = 3000;

    // Solar panel constants
    const PANEL_STC_EFFICIENCY = 0.20; // 20% at STC (25°C)
    const TEMP_COEFFICIENT = -0.004;   // -0.4% per °C above 25°C
    const SYSTEM_LOSSES = 0.14;        // 14% system losses (wiring, inverter, etc.)

    // ==================== DOM REFS ====================
    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => document.querySelectorAll(sel);

    const els = {
        tabBtns: $$('.tab-btn'),
        tabPanels: $$('.tab-panel'),
        tabIndicator: $('.tab-indicator'),
        locationInput: $('#location-input'),
        searchBtn: $('#search-btn'),
        geoBtn: $('#geo-btn'),
        searchResults: $('#search-results'),
        solarLoading: $('#solar-loading'),
        solarEmpty: $('#solar-empty'),
        solarDashboard: $('#solar-dashboard'),
        clock: $('#live-clock'),
    };

    // ==================== STATE ====================
    let currentLat = null;
    let currentLon = null;
    let irradianceChart = null;
    let issMap = null;
    let issMarker = null;
    let issTrail = [];
    let issTrailLine = null;
    let issInterval = null;
    let issMapInitialized = false;

    // ==================== INIT ====================
    function init() {
        setupTabs();
        setupSearch();
        startClock();
    }

    // ==================== CLOCK ====================
    function startClock() {
        function update() {
            const now = new Date();
            els.clock.textContent = now.toLocaleTimeString('en-US', {
                hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
            });
        }
        update();
        setInterval(update, 1000);
    }

    // ==================== TABS ====================
    function setupTabs() {
        els.tabBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.dataset.tab;
                els.tabBtns.forEach(b => { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); });
                btn.classList.add('active');
                btn.setAttribute('aria-selected', 'true');

                els.tabPanels.forEach(p => p.classList.remove('active'));
                $(`#panel-${tab}`).classList.add('active');

                els.tabIndicator.classList.toggle('iss', tab === 'iss');

                if (tab === 'iss') {
                    initISSTracker();
                }
            });
        });
    }

    // ==================== SEARCH & GEOLOCATION ====================
    function setupSearch() {
        els.searchBtn.addEventListener('click', doSearch);
        els.locationInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
        els.geoBtn.addEventListener('click', doGeolocate);

        // Close search results on outside click
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.search-section')) els.searchResults.classList.add('hidden');
        });
    }

    async function doSearch() {
        const query = els.locationInput.value.trim();
        if (!query) return;

        try {
            const res = await fetch(`${OPEN_METEO_GEO}?name=${encodeURIComponent(query)}&count=5&language=en&format=json`);
            const data = await res.json();
            if (!data.results || data.results.length === 0) {
                els.searchResults.innerHTML = '<div class="search-result-item">No results found</div>';
                els.searchResults.classList.remove('hidden');
                return;
            }

            els.searchResults.innerHTML = data.results.map((r, i) => `
                <div class="search-result-item" data-idx="${i}">
                    <strong>${r.name}</strong>
                    <span class="result-country">${[r.admin1, r.country].filter(Boolean).join(', ')}</span>
                </div>
            `).join('');
            els.searchResults.classList.remove('hidden');

            els.searchResults.querySelectorAll('.search-result-item').forEach((el, i) => {
                el.addEventListener('click', () => {
                    const loc = data.results[i];
                    els.locationInput.value = `${loc.name}, ${loc.country || ''}`;
                    els.searchResults.classList.add('hidden');
                    loadSolarData(loc.latitude, loc.longitude, loc.name, loc.country);
                });
            });
        } catch (err) {
            console.error('Search error:', err);
        }
    }

    function doGeolocate() {
        if (!navigator.geolocation) {
            alert('Geolocation is not supported by your browser.');
            return;
        }
        els.geoBtn.style.animation = 'spin 0.8s linear infinite';
        navigator.geolocation.getCurrentPosition(
            async (pos) => {
                els.geoBtn.style.animation = '';
                const { latitude, longitude } = pos.coords;
                // Reverse geocode
                try {
                    const res = await fetch(`${OPEN_METEO_GEO}?name=&latitude=${latitude}&longitude=${longitude}&count=1`);
                    const data = await res.json();
                    const name = data.results?.[0]?.name || 'Your Location';
                    const country = data.results?.[0]?.country || '';
                    els.locationInput.value = `${name}, ${country}`;
                    loadSolarData(latitude, longitude, name, country);
                } catch {
                    els.locationInput.value = `${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°`;
                    loadSolarData(latitude, longitude, 'Your Location', '');
                }
            },
            (err) => {
                els.geoBtn.style.animation = '';
                alert('Unable to get your location. Please search manually.');
                console.error('Geolocation error:', err);
            },
            { enableHighAccuracy: true, timeout: 10000 }
        );
    }

    // ==================== SOLAR DATA ====================
    async function loadSolarData(lat, lon, cityName, country) {
        currentLat = lat;
        currentLon = lon;

        // Show loading
        els.solarEmpty.classList.add('hidden');
        els.solarDashboard.classList.add('hidden');
        els.solarLoading.classList.remove('hidden');

        try {
            const params = new URLSearchParams({
                latitude: lat,
                longitude: lon,
                hourly: [
                    'temperature_2m',
                    'relative_humidity_2m',
                    'cloud_cover',
                    'wind_speed_10m',
                    'shortwave_radiation',
                    'direct_normal_irradiance',
                    'diffuse_radiation',
                    'uv_index'
                ].join(','),
                timezone: 'auto',
                forecast_days: 1
            });

            const res = await fetch(`${OPEN_METEO_FORECAST}?${params}`);
            const data = await res.json();

            els.solarLoading.classList.add('hidden');
            els.solarDashboard.classList.remove('hidden');

            renderWeather(data, cityName, country, lat, lon);
            renderSolarMetrics(data, lat);
            renderChart(data);
            renderTiltAngle(lat);

        } catch (err) {
            els.solarLoading.classList.add('hidden');
            els.solarEmpty.classList.remove('hidden');
            console.error('Forecast fetch error:', err);
        }
    }

    // ==================== RENDER WEATHER ====================
    function renderWeather(data, city, country, lat, lon) {
        const h = data.hourly;
        const now = new Date();
        const currentHour = now.getHours();

        const temp = h.temperature_2m[currentHour];
        const clouds = h.cloud_cover[currentHour];
        const humidity = h.relative_humidity_2m[currentHour];
        const wind = h.wind_speed_10m[currentHour];
        const uv = h.uv_index[currentHour];

        $('#weather-city').textContent = `${city}${country ? ', ' + country : ''}`;
        $('#weather-coords').textContent = `${lat.toFixed(4)}° N, ${lon.toFixed(4)}° E`;
        $('#weather-temp').textContent = `${Math.round(temp)}°C`;
        $('#weather-icon').textContent = getWeatherEmoji(clouds, uv);
        $('#weather-desc').textContent = getWeatherDescription(clouds);
        $('#weather-clouds').textContent = `${Math.round(clouds)}%`;
        $('#weather-humidity').textContent = `${Math.round(humidity)}%`;
        $('#weather-wind').textContent = `${wind.toFixed(1)} km/h`;
        $('#weather-uv').textContent = uv.toFixed(1);
    }

    function getWeatherEmoji(clouds, uv) {
        if (clouds < 15) return '☀️';
        if (clouds < 40) return '🌤️';
        if (clouds < 65) return '⛅';
        if (clouds < 85) return '🌥️';
        return '☁️';
    }

    function getWeatherDescription(clouds) {
        if (clouds < 15) return 'Clear skies — excellent solar';
        if (clouds < 40) return 'Mostly sunny — great solar';
        if (clouds < 65) return 'Partly cloudy — good solar';
        if (clouds < 85) return 'Mostly cloudy — reduced solar';
        return 'Overcast — low solar output';
    }

    // ==================== RENDER SOLAR METRICS ====================
    function renderSolarMetrics(data, lat) {
        const h = data.hourly;
        const now = new Date();
        const currentHour = now.getHours();

        // Current values
        const ghi = h.shortwave_radiation[currentHour] || 0;
        const dni = h.direct_normal_irradiance[currentHour] || 0;
        const temp = h.temperature_2m[currentHour] || 25;

        // Daily aggregates
        const ghiValues = h.shortwave_radiation;
        const dailyEnergyWh = ghiValues.reduce((sum, v) => sum + (v || 0), 0); // Wh/m² (hourly values summed)
        const dailyEnergyKwh = dailyEnergyWh / 1000;

        // Peak sun hours: total irradiance / 1000 W/m²
        const peakSunHours = dailyEnergyWh / 1000;

        // Temperature-adjusted panel efficiency
        const tempDelta = temp - 25;
        const efficiencyFactor = 1 + TEMP_COEFFICIENT * tempDelta;
        const adjustedEfficiency = PANEL_STC_EFFICIENCY * efficiencyFactor * 100;

        // Capacity factor: actual energy vs max possible (24h * 1000 W/m² * panel eff)
        const maxDailyEnergy = 24 * 1000; // Wh/m² theoretical max
        const capacityFactor = (dailyEnergyWh / maxDailyEnergy) * 100;

        // Animate metrics
        animateMetric('#metric-ghi', ghi, 1200);
        animateMetric('#metric-dni', dni, 1000);
        animateMetric('#metric-energy', dailyEnergyKwh, 8, 1);
        animateMetric('#metric-peak', peakSunHours, 10, 1);
        animateMetric('#metric-efficiency', adjustedEfficiency, 100, 1);
        animateMetric('#metric-capacity', capacityFactor, 100, 1);

        // Coverage score
        const coverageScore = calculateCoverageScore(ghi, dni, peakSunHours, adjustedEfficiency, capacityFactor);
        renderCoverageGauge(coverageScore);
    }

    function animateMetric(cardSel, value, maxVal, decimals = 0) {
        const card = $(cardSel);
        const valueEl = card.querySelector('.metric-value');
        const barFill = card.querySelector('.metric-bar-fill');

        // Animate number
        const target = value;
        const duration = 1200;
        const startTime = performance.now();
        const startVal = 0;

        function tick(now) {
            const elapsed = now - startTime;
            const progress = Math.min(elapsed / duration, 1);
            const eased = 1 - Math.pow(1 - progress, 3); // ease-out cubic
            const current = startVal + (target - startVal) * eased;
            valueEl.textContent = current.toFixed(decimals);
            if (progress < 1) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);

        // Animate bar
        const pct = Math.min((value / maxVal) * 100, 100);
        setTimeout(() => { barFill.style.width = `${pct}%`; }, 100);
    }

    // ==================== COVERAGE SCORE ====================
    function calculateCoverageScore(ghi, dni, peakHours, efficiency, capacity) {
        // Weighted composite score 0–100
        const ghiScore = Math.min(ghi / 800, 1) * 25;
        const dniScore = Math.min(dni / 700, 1) * 20;
        const peakScore = Math.min(peakHours / 6, 1) * 25;
        const effScore = Math.min(efficiency / 20, 1) * 15;
        const capScore = Math.min(capacity / 25, 1) * 15;
        return Math.round(ghiScore + dniScore + peakScore + effScore + capScore);
    }

    function renderCoverageGauge(score) {
        const gaugeArc = 251.33; // total arc length
        const offset = gaugeArc - (gaugeArc * score / 100);
        const gaugeFill = $('#gauge-fill');
        const gaugeText = $('#gauge-text');
        const verdict = $('#coverage-verdict');

        setTimeout(() => {
            gaugeFill.style.transition = 'stroke-dashoffset 1.5s cubic-bezier(0.16, 1, 0.3, 1)';
            gaugeFill.setAttribute('stroke-dashoffset', offset);
        }, 200);

        gaugeText.textContent = score;

        if (score >= 80) {
            verdict.textContent = '🌟 Excellent solar coverage — ideal for solar farms';
            verdict.style.color = '#10b981';
        } else if (score >= 60) {
            verdict.textContent = '☀️ Good solar coverage — viable for solar installation';
            verdict.style.color = '#22c55e';
        } else if (score >= 40) {
            verdict.textContent = '⛅ Moderate solar coverage — consider supplemental power';
            verdict.style.color = '#eab308';
        } else if (score >= 20) {
            verdict.textContent = '🌥️ Low solar coverage — limited solar viability';
            verdict.style.color = '#f97316';
        } else {
            verdict.textContent = '☁️ Poor solar coverage — not recommended for solar';
            verdict.style.color = '#ef4444';
        }
    }

    // ==================== CHART ====================
    function renderChart(data) {
        const h = data.hourly;
        const labels = h.time.map(t => {
            const d = new Date(t);
            return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
        });

        const ctx = $('#irradiance-chart').getContext('2d');
        if (irradianceChart) irradianceChart.destroy();

        irradianceChart = new Chart(ctx, {
            type: 'line',
            data: {
                labels,
                datasets: [
                    {
                        label: 'GHI (W/m²)',
                        data: h.shortwave_radiation,
                        borderColor: '#F5A623',
                        backgroundColor: 'rgba(245, 166, 35, 0.08)',
                        fill: true,
                        tension: 0.4,
                        borderWidth: 2,
                        pointRadius: 0,
                        pointHoverRadius: 5,
                        pointHoverBackgroundColor: '#F5A623',
                    },
                    {
                        label: 'DNI (W/m²)',
                        data: h.direct_normal_irradiance,
                        borderColor: '#00D4FF',
                        backgroundColor: 'rgba(0, 212, 255, 0.05)',
                        fill: true,
                        tension: 0.4,
                        borderWidth: 2,
                        pointRadius: 0,
                        pointHoverRadius: 5,
                        pointHoverBackgroundColor: '#00D4FF',
                    },
                    {
                        label: 'Diffuse (W/m²)',
                        data: h.diffuse_radiation,
                        borderColor: '#a78bfa',
                        backgroundColor: 'rgba(167, 139, 250, 0.05)',
                        fill: true,
                        tension: 0.4,
                        borderWidth: 1.5,
                        pointRadius: 0,
                        pointHoverRadius: 5,
                        pointHoverBackgroundColor: '#a78bfa',
                        borderDash: [4, 4],
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    mode: 'index',
                    intersect: false,
                },
                plugins: {
                    legend: {
                        labels: {
                            color: 'rgba(255,255,255,0.6)',
                            font: { family: 'Inter', size: 12 },
                            usePointStyle: true,
                            pointStyle: 'circle',
                            padding: 20,
                        }
                    },
                    tooltip: {
                        backgroundColor: 'rgba(10, 14, 26, 0.9)',
                        borderColor: 'rgba(255,255,255,0.1)',
                        borderWidth: 1,
                        titleFont: { family: 'Inter', weight: '600' },
                        bodyFont: { family: 'JetBrains Mono', size: 12 },
                        padding: 12,
                        cornerRadius: 8,
                    }
                },
                scales: {
                    x: {
                        grid: { color: 'rgba(255,255,255,0.04)' },
                        ticks: {
                            color: 'rgba(255,255,255,0.35)',
                            font: { family: 'JetBrains Mono', size: 10 },
                            maxTicksLimit: 12,
                        }
                    },
                    y: {
                        grid: { color: 'rgba(255,255,255,0.04)' },
                        ticks: {
                            color: 'rgba(255,255,255,0.35)',
                            font: { family: 'JetBrains Mono', size: 10 },
                        },
                        beginAtZero: true,
                    }
                }
            }
        });
    }

    // ==================== TILT ANGLE ====================
    function renderTiltAngle(lat) {
        const optimalTilt = Math.abs(lat) * 0.87 + 3.1; // Rule-of-thumb approximation
        const clampedTilt = Math.min(Math.max(optimalTilt, 5), 65);

        $('#tilt-angle-text').textContent = `${clampedTilt.toFixed(1)}°`;
        $('#tilt-explanation').textContent =
            `At latitude ${Math.abs(lat).toFixed(1)}°, the optimal fixed-tilt angle for year-round energy capture is approximately ${clampedTilt.toFixed(1)}°. ` +
            `This angle maximizes annual solar energy collection by balancing summer and winter sun positions. ` +
            `Adjustable tilt systems can increase yield by 10–25% by tracking seasonal changes.`;

        // Animate panel tilt
        const panelGroup = $('#tilt-panel-group');
        panelGroup.style.transition = 'transform 1s cubic-bezier(0.16, 1, 0.3, 1)';
        panelGroup.setAttribute('transform', `rotate(-${clampedTilt}, 100, 120)`);
    }

    // ==================== ISS TRACKER ====================
    function initISSTracker() {
        if (issMapInitialized) return;
        issMapInitialized = true;

        // Initialize map
        setTimeout(() => {
            issMap = L.map('iss-map', {
                center: [0, 0],
                zoom: 2,
                zoomControl: true,
                attributionControl: false,
            });

            L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png', {
                maxZoom: 18,
            }).addTo(issMap);

            // ISS icon
            const issIcon = L.divIcon({
                className: 'iss-marker-icon',
                html: `<div style="
                    width: 40px; height: 40px;
                    display: flex; align-items: center; justify-content: center;
                    font-size: 28px;
                    filter: drop-shadow(0 0 12px rgba(0, 212, 255, 0.7));
                ">🛰️</div>`,
                iconSize: [40, 40],
                iconAnchor: [20, 20],
            });

            issMarker = L.marker([0, 0], { icon: issIcon }).addTo(issMap);

            // Orbit trail
            issTrailLine = L.polyline([], {
                color: '#00D4FF',
                weight: 2,
                opacity: 0.4,
                dashArray: '6 8',
            }).addTo(issMap);

            // Start polling
            fetchISS();
            issInterval = setInterval(fetchISS, ISS_POLL_MS);

            // Fetch crew
            fetchCrew();
        }, 100);
    }

    async function fetchISS() {
        try {
            const res = await fetch(ISS_API);
            const data = await res.json();

            const lat = parseFloat(data.latitude);
            const lng = parseFloat(data.longitude);
            const alt = parseFloat(data.altitude);
            const vel = parseFloat(data.velocity);
            const vis = data.visibility;
            const footprint = parseFloat(data.footprint);

            // Update marker
            issMarker.setLatLng([lat, lng]);

            // Update trail
            issTrail.push([lat, lng]);
            if (issTrail.length > 200) issTrail.shift();

            // Handle antimeridian wrap for trail — split into segments
            const segments = splitTrailAtAntimeridian(issTrail);
            issTrailLine.setLatLngs(segments);

            // Pan map smoothly
            issMap.panTo([lat, lng], { animate: true, duration: 1.5 });

            // Update stats
            $('#iss-lat').textContent = lat.toFixed(4) + '°';
            $('#iss-lng').textContent = lng.toFixed(4) + '°';
            $('#iss-alt').textContent = alt.toFixed(1);
            $('#iss-vel').textContent = vel.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
            $('#iss-vis').textContent = vis === 'daylight' ? '☀️ Daylight' : '🌙 Eclipse';
            $('#iss-footprint').textContent = footprint.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

        } catch (err) {
            console.error('ISS fetch error:', err);
        }
    }

    function splitTrailAtAntimeridian(trail) {
        if (trail.length < 2) return [trail];
        const segments = [[]];
        segments[0].push(trail[0]);

        for (let i = 1; i < trail.length; i++) {
            const prevLng = trail[i - 1][1];
            const currLng = trail[i][1];
            if (Math.abs(currLng - prevLng) > 180) {
                segments.push([]);
            }
            segments[segments.length - 1].push(trail[i]);
        }
        return segments;
    }

    function fetchCrew() {
        const crewEl = $('#iss-crew-list');
        crewEl.innerHTML = ISS_CREW.map(p => `
            <div class="crew-member">
                <span>🧑‍🚀</span>
                <span>${p.name}</span>
                <span class="crew-craft">${p.craft}</span>
            </div>
        `).join('');
    }

    // ==================== START ====================
    document.addEventListener('DOMContentLoaded', init);
})();
