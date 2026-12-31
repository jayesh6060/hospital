const sidebar = document.querySelector('#sidebar');
const mobile = matchMedia('(max-width:1023px)');
const opener = document.querySelector('[onclick="toggleMobileNav()"]');

function toggleSidebar() {
  if (mobile.matches) return toggleMobileNav();
  const compact = sidebar.classList.toggle('compact');
  sidebar.querySelector('button').setAttribute('aria-label', compact ? 'Expand sidebar' : 'Collapse sidebar');
}

function toggleMobileNav(open = !sidebar.classList.contains('open')) {
  sidebar.classList.toggle('open', open);
  document.body.classList.toggle('drawer-open', open);
  opener.setAttribute('aria-expanded', open);
  sidebar.nextElementSibling.inert = open;
  if (open) sidebar.querySelector('button').focus();
  else opener.focus({preventScroll:true});
}

if (sidebar) {
  const shade = document.createElement('button');
  shade.className = 'shade';
  shade.ariaLabel = 'Close navigation';
  sidebar.before(shade);
  shade.onclick = () => toggleMobileNav(false);
  function syncDrawer() {
    if (sidebar.classList.contains('open')) toggleMobileNav(false);
    sidebar.querySelector('button').ariaLabel = mobile.matches ? 'Close navigation' : sidebar.classList.contains('compact') ? 'Expand sidebar' : 'Collapse sidebar';
  }
  mobile.addEventListener('change', syncDrawer);
  syncDrawer();
  sidebar.querySelectorAll('.nav-item').forEach(link => {
    link.title = link.querySelector('.sidebar-label')?.textContent || link.innerText;
    link.addEventListener('click', () => {
      if (mobile.matches) toggleMobileNav(false);
      window.scrollTo({top:0, behavior:'instant'});
    });
  });
}

const menu = document.querySelector('#site-menu');
if (menu) {
  menu.onclick = () => menu.ariaExpanded = String(document.querySelector('#site-links').classList.toggle('open'));
  document.addEventListener('click', event => {
    if (!menu.contains(event.target) && menu.ariaExpanded === 'true') menu.click();
  });
  document.querySelectorAll('[data-role]').forEach(button => {
    button.onclick = () => {
      document.getElementById('role-tab-' + button.dataset.role).click();
      showLoginView();
    };
  });
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (sidebar?.classList.contains('open')) toggleMobileNav(false);
    if (menu?.ariaExpanded === 'true') menu.click();
    document.querySelector('[id$="-modal"]:not(.hidden) button[onclick^="close"]')?.click();
  }
});
document.querySelectorAll('article[onclick]').forEach(card => {
  if (card.querySelector('button,a')) return;
  card.tabIndex = 0;
  card.role = 'button';
  card.onkeydown = event => {
    if (['Enter',' '].includes(event.key)) {
      event.preventDefault();
      card.click();
    }
  };
});

// Keep narrow records labeled even when an API refresh replaces the rows.
function labelRows(table) {
  const headings = Array.from(table.tHead?.rows[0]?.cells || [], cell => cell.textContent.trim());
  if (!headings.length) return;
  table.parentElement.classList.add('records');
  table.querySelectorAll('tbody tr').forEach(row => {
    for (const cell of row.cells) {
      if (cell.colSpan === 1) cell.dataset.field = headings[cell.cellIndex] || 'Actions';
    }
    if (row.onclick && !row.querySelector('button,a,input,select')) {
      row.tabIndex = 0;
      row.onkeydown = event => {
        if (event.key === 'Enter') row.click();
      };
    }
  });
}
document.querySelectorAll('table').forEach(labelRows);
new MutationObserver(changes => {
  const tables = new Set();
  for (const change of changes) {
    const parent = change.target.closest('table');
    if (parent) tables.add(parent);
    for (const node of change.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches('table')) tables.add(node);
      node.querySelectorAll('table').forEach(table => tables.add(table));
    }
  }
  tables.forEach(labelRows);
}).observe(document.body, {childList:true,subtree:true});

// Existing modal handlers toggle the hidden class after rendering their content.
document.querySelectorAll('.fixed[id$="-modal"]').forEach(dialog => {
  let trigger;
  dialog.role = 'dialog';
  dialog.ariaModal = 'true';
  dialog.tabIndex = -1;
  const heading = dialog.querySelector('h1,h2,h3');
  if (heading) {
    heading.id ||= dialog.id + '-heading';
    dialog.setAttribute('aria-labelledby', heading.id);
  }
  dialog.querySelector('button[onclick^="close"]')?.setAttribute('aria-label','Close dialog');
  new MutationObserver(() => {
    if (dialog.classList.contains('hidden')) {
      trigger?.focus({preventScroll:true});
    } else {
      trigger = document.activeElement;
      dialog.firstElementChild.scrollTop = 0;
      dialog.focus({preventScroll:true});
    }
  }).observe(dialog, {attributes:true,attributeFilter:['class']});
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button,input,textarea,select,a[href],[tabindex="0"]')]
      .filter(el => !el.disabled && el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && [first,dialog].includes(event.target)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first.focus();
    }
  });
});
