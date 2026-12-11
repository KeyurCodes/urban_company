// One map API for the whole app. Uses Google Maps when a key is configured,
// otherwise MapLibre with OpenFreeMap (free OpenStreetMap-based map, no key needed).
window.HSMap = (function () {
  const provider = window.MAP_PROVIDER === 'google' && window.google && google.maps ? 'google' : (window.maplibregl ? 'osm' : 'none');
  const STYLE = 'https://tiles.openfreemap.org/styles/liberty';

  const COLORS = { home: '#0f6b5f', pro: '#f2a93b', dot: '#f2a93b', job: '#0f6b5f', grey: '#9a9a9a' };

  const pinSvg = color => `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="44" viewBox="0 0 34 44"><path d="M17 1C8.2 1 1 8 1 16.7 1 28.6 17 43 17 43s16-14.4 16-26.3C33 8 25.8 1 17 1z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="17" cy="17" r="6" fill="#fff"/></svg>`;
  const proSvg = color => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" fill="${color}" stroke="#fff" stroke-width="3"/><circle cx="20" cy="15.5" r="4.5" fill="#fff"/><path d="M11.5 29a8.5 8.5 0 0 1 17 0" fill="#fff"/></svg>`;
  const dotSvg = color => `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><circle cx="11" cy="11" r="10" fill="${color}" fill-opacity=".25"/><circle cx="11" cy="11" r="5.5" fill="${color}" stroke="#fff" stroke-width="2"/></svg>`;
  const iconSvg = (kind, color) => (kind === 'pro' ? proSvg(color) : kind === 'dot' ? dotSvg(color) : pinSvg(color));
  const iconSize = kind => (kind === 'pro' ? [40, 40, 20, 20] : kind === 'dot' ? [22, 22, 11, 11] : [34, 44, 17, 43]);

  /* ---------- Map object ---------- */
  function create(el, opts) {
    const { lat, lng, zoom = 14, interactive = true } = opts;
    if (provider === 'none') {
      el.innerHTML = '<div style="padding:18px;color:#80868d;font-size:14px">Map could not load. Check your internet connection.</div>';
      return { addMarker() { return { setPos() {}, remove() {} }; }, line() { return { setPath() {}, remove() {} }; }, fit() {}, onClick() {}, center() {}, popup() {}, closePopup() {}, resize() {} };
    }
    if (provider === 'google') {
      const map = new google.maps.Map(el, {
        center: { lat, lng }, zoom, disableDefaultUI: true, zoomControl: true, gestureHandling: interactive ? 'cooperative' : 'none', clickableIcons: false,
        styles: [{ featureType: 'poi.business', stylers: [{ visibility: 'off' }] }],
      });
      const info = new google.maps.InfoWindow();
      return {
        raw: map,
        addMarker({ lat, lng, kind = 'home', color, label, draggable = false, onDragEnd }) {
          const [w, h, ax, ay] = iconSize(kind);
          const m = new google.maps.Marker({
            map, position: { lat, lng }, draggable, title: label ? label.replace(/<[^>]+>/g, '') : '',
            icon: { url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(iconSvg(kind, color || COLORS[kind])), scaledSize: new google.maps.Size(w, h), anchor: new google.maps.Point(ax, ay) },
            zIndex: kind === 'dot' ? 1 : 10,
          });
          if (label) m.addListener('click', () => { info.setContent(label); info.open({ map, anchor: m }); });
          if (onDragEnd) m.addListener('dragend', e => onDragEnd(e.latLng.lat(), e.latLng.lng()));
          return { setPos: (a, b) => m.setPosition({ lat: a, lng: b }), remove: () => m.setMap(null) };
        },
        line(points, color = COLORS.home) {
          const pl = new google.maps.Polyline({ map, path: points.map(p => ({ lat: p.lat, lng: p.lng })), strokeColor: color, strokeOpacity: 0, icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.8, scale: 3 }, offset: '0', repeat: '14px' }] });
          return { setPath: pts => pl.setPath(pts.map(p => ({ lat: p.lat, lng: p.lng }))), remove: () => pl.setMap(null) };
        },
        fit(points) {
          const pts = points.filter(p => p && p.lat != null);
          if (pts.length === 1) { map.setCenter(pts[0]); return; }
          const b = new google.maps.LatLngBounds(); pts.forEach(p => b.extend(p)); map.fitBounds(b, 60);
        },
        onClick(fn) { map.addListener('click', e => fn(e.latLng.lat(), e.latLng.lng())); },
        center(a, b, z) { map.setCenter({ lat: a, lng: b }); if (z) map.setZoom(z); },
        popup(a, b, html) { info.setContent(html); info.setPosition({ lat: a, lng: b }); info.open({ map }); return info; },
        closePopup() { info.close(); },
        resize() {},
      };
    }
    // MapLibre + OpenFreeMap
    const map = new maplibregl.Map({
      container: el, style: STYLE, center: [lng, lat], zoom: zoom - 0.5,
      interactive, scrollZoom: false, cooperativeGestures: false, attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false,
    });
    if (interactive) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
    map.touchZoomRotate && map.touchZoomRotate.disableRotation();
    const ready = fn => (map.isStyleLoaded() ? fn() : map.once('load', fn));
    let openPopup = null, lineSeq = 0;
    return {
      raw: map,
      addMarker({ lat, lng, kind = 'home', color, label, draggable = false, onDragEnd }) {
        const el = document.createElement('div');
        el.innerHTML = iconSvg(kind, color || COLORS[kind]);
        el.style.lineHeight = '0';
        el.style.cursor = label ? 'pointer' : 'default';
        const m = new maplibregl.Marker({ element: el, anchor: kind === 'home' ? 'bottom' : 'center', draggable }).setLngLat([lng, lat]).addTo(map);
        if (label) m.setPopup(new maplibregl.Popup({ offset: kind === 'home' ? 40 : 22, closeButton: false }).setHTML(label));
        if (onDragEnd) m.on('dragend', () => { const p = m.getLngLat(); onDragEnd(p.lat, p.lng); });
        return { setPos: (a, b) => m.setLngLat([b, a]), remove: () => m.remove() };
      },
      line(points, color = COLORS.home) {
        const id = 'line' + ++lineSeq;
        const data = pts => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts.map(p => [p.lng, p.lat]) } });
        let pending = points, removed = false;
        ready(() => {
          if (removed) return;
          map.addSource(id, { type: 'geojson', data: data(pending) });
          map.addLayer({ id, type: 'line', source: id, paint: { 'line-color': color, 'line-width': 3, 'line-dasharray': [2, 2] }, layout: { 'line-cap': 'round' } });
        });
        return {
          setPath: pts => { pending = pts; const src = map.getSource(id); if (src) src.setData(data(pts)); },
          remove: () => { removed = true; if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id); },
        };
      },
      fit(points) {
        const pts = points.filter(p => p && p.lat != null);
        if (!pts.length) return;
        if (pts.length === 1) { map.setCenter([pts[0].lng, pts[0].lat]); return; }
        const b = new maplibregl.LngLatBounds();
        pts.forEach(p => b.extend([p.lng, p.lat]));
        map.fitBounds(b, { padding: 60, maxZoom: 16, duration: 0 });
      },
      onClick(fn) { map.on('click', e => fn(e.lngLat.lat, e.lngLat.lng)); },
      center(a, b, z) { map.jumpTo({ center: [b, a], zoom: z || map.getZoom() }); },
      popup(a, b, html) {
        if (openPopup) openPopup.remove();
        openPopup = new maplibregl.Popup({ closeButton: false, offset: 42, maxWidth: '280px' }).setLngLat([b, a]).setHTML(html).addTo(map);
        return openPopup;
      },
      closePopup() { if (openPopup) { openPopup.remove(); openPopup = null; } },
      resize() { setTimeout(() => map.resize(), 60); },
    };
  }

  /* ---------- Address lookup ---------- */
  let geocoder = null;
  const g = () => (geocoder = geocoder || new google.maps.Geocoder());
  const comp = (r, type) => (r.address_components.find(c => c.types.includes(type)) || {}).long_name || '';

  async function search(q, near) {
    if (provider === 'google') {
      const { results } = await g().geocode({ address: q, componentRestrictions: { country: 'IN' } }).catch(() => ({ results: [] }));
      return results.slice(0, 5).map(r => ({ lat: r.geometry.location.lat(), lng: r.geometry.location.lng(), label: r.formatted_address }));
    }
    let url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=in&limit=5&q=${encodeURIComponent(q)}`;
    if (near) url += `&viewbox=${near.lng - 0.3},${near.lat + 0.3},${near.lng + 0.3},${near.lat - 0.3}`;
    const r = await fetch(url, { headers: { 'Accept-Language': 'en' } }).then(x => (x.ok ? x.json() : [])).catch(() => []);
    return r.map(x => ({ lat: +x.lat, lng: +x.lon, label: x.display_name }));
  }

  // Returns { label, line1, area, city, postcode }
  async function reverse(lat, lng) {
    if (provider === 'google') {
      const { results } = await g().geocode({ location: { lat, lng } }).catch(() => ({ results: [] }));
      const r = results[0];
      if (!r) return null;
      const line1 = [comp(r, 'premise'), comp(r, 'street_number'), comp(r, 'route')].filter(Boolean).join(', ');
      return { label: r.formatted_address, line1, area: comp(r, 'sublocality_level_1') || comp(r, 'sublocality') || comp(r, 'neighborhood'), city: comp(r, 'locality'), postcode: comp(r, 'postal_code') };
    }
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&zoom=18&lat=${lat}&lon=${lng}`, { headers: { 'Accept-Language': 'en' } }).then(x => (x.ok ? x.json() : null)).catch(() => null);
    if (!r || !r.address) return null;
    const a = r.address;
    const line1 = [a.building || a.amenity || a.house_name, a.house_number, a.road].filter(Boolean).join(', ');
    return { label: r.display_name, line1, area: a.suburb || a.neighbourhood || a.quarter || a.city_district || '', city: a.city || a.town || a.state_district || '', postcode: a.postcode || '' };
  }

  /* ---------- Shortcuts used by pages ---------- */
  function show(el, points, opts = {}) {
    const valid = points.filter(p => p.lat != null && p.lng != null);
    if (!valid.length) { el.style.display = 'none'; return null; }
    const m = create(el, { lat: valid[0].lat, lng: valid[0].lng, zoom: opts.zoom || 14, interactive: opts.interactive !== false });
    valid.forEach(p => m.addMarker({ lat: p.lat, lng: p.lng, kind: p.kind || 'home', color: p.color, label: p.label }));
    if (valid.length > 1) m.fit(valid);
    return m;
  }

  // Pin you can drag or tap. Calls onPick(lat, lng) whenever the pin moves.
  function picker(el, lat, lng, onPick) {
    const m = create(el, { lat, lng, zoom: 16 });
    const pin = m.addMarker({ lat, lng, kind: 'home', draggable: true, onDragEnd: (a, b) => onPick(a, b, 'drag') });
    m.onClick((a, b) => { pin.setPos(a, b); onPick(a, b, 'tap'); });
    return { map: m, moveTo(a, b, z) { pin.setPos(a, b); m.center(a, b, z || 17); onPick(a, b, 'move'); } };
  }

  return { provider, create, show, picker, search, reverse, COLORS };
})();
