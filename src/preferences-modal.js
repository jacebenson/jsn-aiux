/**
 * Self-contained User Preferences modal for `jsn-aiux dev` mirroring ServiceNow's
 * Horizon User Preferences categories (Display, Theme, Accessibility, Notifications,
 * Debugging, Language & Region, User Experience) backed by /api/now/table/sys_user_preference.
 */
export const PREFERENCES_MODAL_HTML = `
<button id="jsn-prefs-open" style="margin-top:auto;display:flex;align-items:center;gap:8px;padding:9px 10px;border-radius:8px;border:1px solid #e5e7eb;background:#f9fafb;color:#111827;font-size:13px;font-weight:600;cursor:pointer;width:100%;">
  <span>⚙️</span><span>User Preferences</span>
</button>
<div id="jsn-prefs-backdrop" style="display:none;position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9999;align-items:center;justify-content:center;padding:20px;">
  <div style="background:#fff;color:#111827;border-radius:14px;width:min(780px,96vw);max-height:82vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,.25);">
    <div style="display:flex;justify-content:space-between;align-items:center;padding:16px 20px;border-bottom:1px solid #e5e7eb;">
      <div>
        <div style="font-size:16px;font-weight:700;">User Preferences</div>
        <div id="jsn-prefs-status" style="font-size:12px;color:#6b7280;">Synced with /api/now/table/sys_user_preference</div>
      </div>
      <button id="jsn-prefs-close" style="border:0;background:transparent;font-size:20px;cursor:pointer;color:#6b7280;">✕</button>
    </div>
    <div style="display:flex;flex:1;min-height:380px;overflow:hidden;">
      <nav id="jsn-prefs-tabs" style="width:200px;border-right:1px solid #e5e7eb;padding:10px;display:flex;flex-direction:column;gap:4px;background:#f9fafb;"></nav>
      <div id="jsn-prefs-body" style="flex:1;padding:20px;overflow:auto;display:flex;flex-direction:column;gap:14px;"></div>
    </div>
  </div>
</div>
<script>
(function() {
  var SECTIONS = [
    {
      id: 'display', label: 'Display',
      items: [
        { key: 'tabbed.forms', label: 'Organize form sections & related lists in tabs', type: 'bool', def: true },
        { key: 'glide.ui.related_list_timing', label: 'Load related lists with the form', type: 'select', options: ['default', 'ondemand', 'deferred'], def: 'default' },
        { key: 'glide.ui.list_wrap', label: 'Put line breaks in lists', type: 'bool', def: true },
        { key: 'glide.ui.polaris.quick_edit_favorites', label: 'Show ability to quick edit favorites', type: 'bool', def: true },
        { key: 'glide.ui.polaris.menu_filter_other', label: 'Show results from other menus when filtering', type: 'bool', def: true },
        { key: 'glide.ui.polaris.density', label: 'Display density', type: 'select', options: ['default', 'compact'], def: 'default' }
      ]
    },
    {
      id: 'theme', label: 'Theme',
      items: [
        { key: 'glide.ui.polaris.theme.variant', label: 'Theme variant', type: 'select', options: ['default', 'dark', 'high-contrast'], def: 'default' }
      ]
    },
    {
      id: 'accessibility', label: 'Accessibility',
      items: [
        { key: 'glide.ui.accessibility', label: 'Enable accessibility features', type: 'bool', def: false },
        { key: 'glide.ui.polaris.reduced_motion', label: 'Reduce motion', type: 'bool', def: false },
        { key: 'glide.ui.polaris.data_viz_patterns', label: 'Data visualization patterns', type: 'bool', def: false }
      ]
    },
    {
      id: 'notifications', label: 'Notifications',
      items: [
        { key: 'notification.enable', label: 'Enable notifications', type: 'bool', def: true },
        { key: 'notification.sound', label: 'Play notification sound', type: 'bool', def: false }
      ]
    },
    {
      id: 'debugging', label: 'Debugging',
      items: [
        { key: 'jsn.aiux.debug_borders', label: 'Highlight Web Component boundaries', type: 'bool', def: false },
        { key: 'jsn.aiux.debug_logs', label: 'Verbose console logging', type: 'bool', def: false }
      ]
    },
    {
      id: 'language', label: 'Language & Region',
      items: [
        { key: 'user.language', label: 'Language', type: 'select', options: ['en', 'es', 'fr', 'de', 'ja'], def: 'en' },
        { key: 'user.timezone', label: 'Time zone', type: 'select', options: ['System', 'US/Central', 'US/Eastern', 'US/Pacific', 'UTC'], def: 'System' }
      ]
    },
    {
      id: 'ux', label: 'User Experience',
      items: [
        { key: 'glide.ui.polaris.experience', label: 'Next Experience UI', type: 'bool', def: true },
        { key: 'glide.ui.compact', label: 'Compact lists & forms', type: 'bool', def: false }
      ]
    }
  ];

  var state = {};
  var activeTab = 'display';
  var backdrop = document.getElementById('jsn-prefs-backdrop');
  var tabsEl = document.getElementById('jsn-prefs-tabs');
  var bodyEl = document.getElementById('jsn-prefs-body');
  var statusEl = document.getElementById('jsn-prefs-status');

  function applyLocalEffects() {
    var theme = state['glide.ui.polaris.theme.variant'] || 'default';
    document.body.style.filter = theme === 'dark' ? 'invert(0.92) hue-rotate(180deg)' : '';
    var density = state['glide.ui.polaris.density'] || 'default';
    document.body.style.fontSize = density === 'compact' ? '13px' : '';
    var borders = state['jsn.aiux.debug_borders'] === 'true' || state['jsn.aiux.debug_borders'] === true;
    document.querySelectorAll('main .card > *').forEach(function(el) {
      el.style.outline = borders ? '2px dashed #38bdf8' : '';
    });
  }

  function loadPrefs() {
    var keys = SECTIONS.flatMap(function(s) { return s.items.map(function(i) { return i.key; }); });
    var q = encodeURIComponent('nameIN' + keys.join(','));
    fetch('/api/now/table/sys_user_preference?sysparm_query=' + q + '&sysparm_fields=sys_id,name,value&sysparm_limit=50')
      .then(function(r) { return r.json(); })
      .then(function(json) {
        var rows = (json && json.result) || [];
        rows.forEach(function(row) { state[row.name] = row.value; });
        statusEl.textContent = 'Loaded ' + rows.length + ' preference(s) from ServiceNow';
        applyLocalEffects();
        render();
      })
      .catch(function() {
        statusEl.textContent = 'Offline / local preview mode';
        render();
      });
  }

  function savePref(key, val) {
    state[key] = String(val);
    applyLocalEffects();
    statusEl.textContent = 'Saving ' + key + '...';
    fetch('/api/now/table/sys_user_preference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: key, value: String(val) })
    })
      .then(function() { statusEl.textContent = 'Saved ' + key + ' = ' + val; })
      .catch(function() { statusEl.textContent = 'Saved locally (' + key + ' = ' + val + ')'; });
  }

  function render() {
    tabsEl.innerHTML = SECTIONS.map(function(s) {
      var active = s.id === activeTab;
      return '<button data-tab="' + s.id + '" style="text-align:left;padding:8px 10px;border-radius:8px;border:0;cursor:pointer;font-size:13px;background:' + (active ? '#e5e7eb' : 'transparent') + ';font-weight:' + (active ? '600' : '400') + ';color:#111827;">' + s.label + '</button>';
    }).join('');
    tabsEl.querySelectorAll('[data-tab]').forEach(function(btn) {
      btn.onclick = function() { activeTab = btn.dataset.tab; render(); };
    });

    var sec = SECTIONS.find(function(s) { return s.id === activeTab; }) || SECTIONS[0];
    bodyEl.innerHTML = '<h3 style="margin:0 0 6px;font-size:15px;">' + sec.label + '</h3>' + sec.items.map(function(item) {
      var cur = state[item.key] !== undefined ? state[item.key] : item.def;
      if (item.type === 'bool') {
        var checked = cur === true || cur === 'true';
        return '<label style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 12px;border:1px solid #e5e7eb;border-radius:8px;font-size:13px;"><span>' + item.label + '</span><input type="checkbox" data-key="' + item.key + '" ' + (checked ? 'checked' : '') + ' /></label>';
      }
      return '<label style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 12px;border:1px solid #e5e7eb;border-radius:8px;font-size:13px;"><span>' + item.label + '</span><select data-key="' + item.key + '" style="padding:4px 8px;border-radius:6px;border:1px solid #d1d5db;">' + item.options.map(function(o) { return '<option value="' + o + '"' + (String(cur) === o ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select></label>';
    }).join('');

    bodyEl.querySelectorAll('[data-key]').forEach(function(el) {
      el.onchange = function() {
        var val = el.type === 'checkbox' ? el.checked : el.value;
        savePref(el.dataset.key, val);
      };
    });
  }

  document.getElementById('jsn-prefs-open').onclick = function() {
    backdrop.style.display = 'flex';
    render();
    loadPrefs();
  };
  document.getElementById('jsn-prefs-close').onclick = function() {
    backdrop.style.display = 'none';
  };
  backdrop.onclick = function(e) {
    if (e.target === backdrop) backdrop.style.display = 'none';
  };
})();
</script>
`;
