window.MedTrackAPI = (function () {
  var TOKEN_KEY = 'medtrack_token';
  var USER_KEY = 'medtrack_user';

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
  }

  function getUser() {
    var raw = localStorage.getItem(USER_KEY) || sessionStorage.getItem(USER_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function setSession(token, user, remember) {
    var store = remember ? localStorage : sessionStorage;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
    store.setItem(TOKEN_KEY, token);
    store.setItem(USER_KEY, JSON.stringify(user));
  }

  function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  }

  function requireAuth(allowedRoles) {
    var token = getToken();
    var user = getUser();
    if (!token || !user) {
      window.location.href = '/';
      return null;
    }
    if (allowedRoles && allowedRoles.length && allowedRoles.indexOf(user.role) === -1) {
      if (user.role === 'admin') window.location.href = '/admin.html';
      else if (user.role === 'doctor') window.location.href = '/doctor.html';
      else window.location.href = '/patient.html';
      return null;
    }
    return user;
  }

  async function request(url, options) {
    options = options || {};
    var headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    var token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;

    const source = document.activeElement;
    const pendingButton = options.method && options.method !== 'GET' && source?.matches('button:enabled');
    if (pendingButton) { source.disabled = true; source.setAttribute('aria-busy','true'); }
    let res;
    try {
      res = await fetch(url, Object.assign({signal:AbortSignal.timeout(45000)}, options, { headers: headers }));
    } finally {
      if (pendingButton) { source.disabled = false; source.removeAttribute('aria-busy'); }
    }
    if (res.status === 401 && !url.startsWith('/api/auth/login')) {
      clearSession();
      window.location.href = '/';
      throw new Error('Session expired');
    }
    var contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/csv')) {
      if (!res.ok) throw new Error('Export failed');
      return res.text();
    }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      const failure=new Error(data.error || 'Request failed');
      failure.name='RequestError';
      throw failure;
    }
    if (url==='/api/settings' && options.method==='PATCH' && data.user) {
      const store = localStorage.getItem(TOKEN_KEY) ? localStorage : sessionStorage;
      store.setItem(USER_KEY, JSON.stringify(data.user));
      const label = document.getElementById('user-name');
      if (label) label.textContent = data.user.full_name;
    }
    return data;
  }

  function toast(message, type) {
    var existing = document.getElementById('medtrack-toast');
    if (existing) existing.remove();
    var el = document.createElement('div');
    el.id = 'medtrack-toast';
    el.role = type==='error' ? 'alert' : 'status';
    var bg = type === 'error' ? 'bg-error-container text-on-error-container border-error' : 'bg-surface-card text-on-surface border-primary';
    el.className = 'fixed bottom-5 right-5 z-50 px-4 py-3 rounded-lg border shadow-md flex items-center gap-2.5 max-w-sm ' + bg;
    el.innerHTML = '<span class="material-symbols-outlined text-[18px]">' + (type === 'error' ? 'error' : 'check_circle') + '</span><span class="font-body text-body-sm font-medium"></span>';
    el.querySelector('span:last-child').textContent = message;
    document.body.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.remove();
    }, 3200);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function wireGlobalShell(config) {
    config = config || {};
    var searchInput = document.getElementById('global-search-input');
    var searchDropdown = document.getElementById('global-search-results');
    if (searchInput && searchDropdown) {
      searchDropdown.addEventListener('click',async event=>{
        const button=event.target.closest('[data-type]');
        if (!button) return;
        const {type,id}=button.dataset;
        searchDropdown.classList.add('hidden');
        if (type==='Bed') location.href='/beds.html?q='+encodeURIComponent(button.querySelector('p').textContent.split(' (')[0]);
        if (type==='Patient') return config.role==='admin' ? openAdminPatientDetails(Number(id)) : openPatientDetailsModal(Number(id));
        if (type==='Doctor') {
          await loadAdminDoctors();
          openDoctorProfileModal(adminDoctorsCache.findIndex(d=>String(d.id)===id));
        }
        if (type==='Invoice') {
          await loadAdminBilling();
          openViewInvoiceModal(adminInvoicesCache.findIndex(i=>String(i.id)===id));
        }
      });
      var timer = null;
      searchInput.addEventListener('input', function () {
        clearTimeout(timer);
        var q = searchInput.value.trim();
        if (!q) {
          searchDropdown.classList.add('hidden');
          searchDropdown.innerHTML = '';
          return;
        }
        timer = setTimeout(async function () {
          try {
            var data = await request('/api/search?q=' + encodeURIComponent(q));
            if (searchInput.value.trim() !== q) return;
            if (!data.results || data.results.length === 0) {
              searchDropdown.innerHTML = '<div class="p-3 text-body-sm text-text-muted">No matching hospital records found.</div>';
            } else {
              searchDropdown.innerHTML = data.results
                .map(function (r) {
                  return (
                    '<button type="button" class="w-full text-left px-3 py-2 hover:bg-light-aqua/50 flex items-center justify-between gap-2 border-b border-border last:border-b-0" data-type="' +
                    escapeHtml(r.type) + '" data-id="' + Number(r.id) + '">' +
                    '<div><p class="font-title text-title-md text-on-surface">' +
                    escapeHtml(r.title) +
                    '</p><p class="font-body text-body-sm text-text-muted">' +
                    escapeHtml(r.subtitle) +
                    '</p></div>' +
                    '<span class="px-2 py-0.5 rounded bg-surface-muted text-label-sm text-text-muted">' +
                    escapeHtml(r.type) +
                    '</span></button>'
                  );
                })
                .join('');
            }
            searchDropdown.classList.remove('hidden');
          } catch (e) {
            console.error(e);
          }
        }, 200);
      });
      document.addEventListener('click', function (ev) {
        if (!searchInput.contains(ev.target) && !searchDropdown.contains(ev.target)) {
          searchDropdown.classList.add('hidden');
        }
      });
    }

    var notifBtn = document.getElementById('btn-notifications');
    var notifPanel = document.getElementById('notifications-panel');
    if (notifBtn && notifPanel) {
      notifBtn.addEventListener('click', async function (ev) {
        ev.stopPropagation();
        notifPanel.classList.toggle('hidden');
        if (!notifPanel.classList.contains('hidden')) {
          await loadNotifications();
        }
      });
      document.addEventListener('click', function (ev) {
        if (!notifPanel.contains(ev.target) && !notifBtn.contains(ev.target)) {
          notifPanel.classList.add('hidden');
        }
      });
    }

    var signOutBtn = document.getElementById('btn-sign-out');
    if (signOutBtn) {
      signOutBtn.addEventListener('click', async function () {
        try { await request('/api/auth/logout',{method:'POST'}); }
        catch { toast('Could not revoke the session. Try again.','error'); return; }
        clearSession();
        window.location.href = '/';
      });
    }

    var settingsHeaderBtn = document.getElementById('btn-header-settings');
    if (settingsHeaderBtn && typeof config.onOpenSettings === 'function') {
      settingsHeaderBtn.addEventListener('click', config.onOpenSettings);
    }

    loadNotifications();
  }

  async function loadNotifications() {
    var listEl = document.getElementById('notifications-list');
    var dotEl = document.getElementById('notifications-dot');
    if (!listEl) return;
    try {
      var data = await request('/api/notifications');
      if (dotEl) {
        dotEl.classList.toggle('hidden', !data.unreadCount);
      }
      if (!data.notifications || data.notifications.length === 0) {
        listEl.innerHTML = '<p class="p-3 text-body-sm text-text-muted">No notifications.</p>';
        return;
      }
      listEl.innerHTML = data.notifications
        .map(function (n) {
          return (
            '<div class="p-3 border-b border-border last:border-b-0 ' +
            (n.is_read ? 'opacity-75' : 'bg-light-aqua/25') +
            '"><p class="font-title text-title-md text-on-surface">' +
            escapeHtml(n.title) +
            '</p><p class="font-body text-body-sm text-text-muted mt-0.5">' +
            escapeHtml(n.message) +
            '</p></div>'
          );
        })
        .join('');
    } catch {
      // ignore
    }
  }

  async function markAllNotificationsRead() {
    await request('/api/notifications/read-all', { method: 'POST' });
    await loadNotifications();
    toast('All notifications marked as read');
  }

  function reportLink(r) {
    return r.has_file ? '<button type="button" class="text-primary-deep text-label-lg" onclick="MedTrackAPI.downloadReport('+Number(r.id)+')">Download original</button>' : '';
  }

  async function downloadReport(id) {
    const file = await request('/api/reports/'+id+'/file');
    const bytes = Uint8Array.from(atob(file.content), c=>c.charCodeAt(0));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
    link.download = file.name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }

  window.addEventListener('unhandledrejection',event=>{
    if (['RequestError','TimeoutError'].includes(event.reason?.name) || event.reason?.message==='Failed to fetch') {
      event.preventDefault();
      toast(event.reason.message,'error');
    }
  });
  function bindTabHistory(defaultTab, onTabChange) {
    function getHashTab() {
      return (window.location.hash || '').replace(/^#/, '').trim();
    }
    function sync(tab, fromHistory) {
      if (!fromHistory && tab && getHashTab() !== tab) {
        history.pushState({ tab: tab }, '', '#' + tab);
      }
    }
    window.addEventListener('popstate', function () {
      var tab = getHashTab() || defaultTab;
      onTabChange(tab, null, true);
    });
    var initial = getHashTab() || defaultTab;
    if (!getHashTab()) {
      history.replaceState({ tab: initial }, '', '#' + initial);
    }
    return { sync: sync, initialTab: initial };
  }

  window.addEventListener('pageshow',event=>{
    if (event.persisted && document.getElementById('sidebar')) location.reload();
  });
  return {
    reportLink,downloadReport,bindTabHistory,
    getToken: getToken,
    getUser: getUser,
    setSession: setSession,
    clearSession: clearSession,
    requireAuth: requireAuth,
    request: request,
    toast: toast,
    escapeHtml: escapeHtml,
    wireGlobalShell: wireGlobalShell,
    loadNotifications: loadNotifications,
    markAllNotificationsRead: markAllNotificationsRead,
  };
})();

