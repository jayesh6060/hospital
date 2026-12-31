// Run before the stylesheets to avoid a light flash on page navigation.
(() => {
  const key = 'medtrack.theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  let choice;
  try { choice = localStorage.getItem(key); } catch {}

  function render() {
    const dark = choice ? choice === 'dark' : system.matches;
    document.documentElement.classList.toggle('dark', dark);
    document.querySelectorAll('.theme-switch').forEach(button => {
      button.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
      button.setAttribute('aria-label', button.title);
      button.firstElementChild.textContent = dark ? 'light_mode' : 'dark_mode';
    });
  }
  render();
  system.addEventListener('change', render);
  window.addEventListener('storage', event => {
    if (event.key === key) { choice = event.newValue; render(); }
  });
  document.addEventListener('DOMContentLoaded', () => {
    for (const selector of ['header .action','#login-view [onclick="showLandingView()"]','#btn-notifications','.med-topbar #btn-sign-out']) {
      const anchor = document.querySelector(selector);
      if (!anchor || anchor.closest('header')?.querySelector('.theme-switch')) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'theme-switch';
      button.innerHTML = '<span aria-hidden="true" class="material-symbols-outlined"></span>';
      button.onclick = () => {
        choice = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
        try { localStorage.setItem(key,choice); } catch {}
        render();
      };
      if (anchor.closest('#login-view')) anchor.parentElement.append(button);
      else anchor.before(button);
    }
    render();
  });
})();
