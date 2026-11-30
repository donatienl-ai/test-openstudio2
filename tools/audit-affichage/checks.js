// Contrôles d'affichage exécutés dans la page. Renvoie une liste de défauts { type, sel, detail }.
// Règles vérifiées :
//  R1 aucune barre de défilement horizontale sur la page
//  R2 aucun élément ne déborde hors de l'écran (sauf dans un conteneur à défilement horizontal voulu)
//  R3 aucun chevauchement entre deux éléments du flux normal
//  R4 aucun texte coupé ou qui sort de son cadre
//  R5 texte lisible : 12 px minimum
//  R6 chaque CTA visible est réellement cliquable (rien ne le recouvre)
//  R7 cibles tactiles : 24 px minimum partout (WCAG 2.5.8), 44 px sur écran tactile pour les boutons
//  R8 un en-tête de navigation ne passe jamais sur deux lignes (sinon : menu burger)
(opts) => {
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const issues = [];
  const seen = new Set();
  const add = (type, el, detail) => {
    const sel = describe(el);
    const k = type + '|' + sel + '|' + detail;
    if (seen.has(k)) return; seen.add(k);
    issues.push({ type, sel, detail });
  };
  function describe(el) {
    if (!el || el.nodeType !== 1) return String(el);
    const parts = [];
    let e = el;
    for (let i = 0; e && e.nodeType === 1 && i < 4; i++, e = e.parentElement) {
      let s = e.tagName.toLowerCase();
      if (e.id) { s += '#' + e.id; parts.unshift(s); break; }
      const cls = [...e.classList].slice(0, 2).join('.');
      if (cls) s += '.' + cls;
      const da = e.getAttribute('data-a'); if (da) s += `[data-a=${da}]`;
      parts.unshift(s);
    }
    const txt = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return parts.join(' > ') + (txt ? ` «${txt}»` : '');
  }
  const cs = el => getComputedStyle(el);
  function visible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      const s = cs(e);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      if (s.clip === 'rect(0px, 0px, 0px, 0px)' || (s.position === 'absolute' && r.width <= 1)) return false;
    }
    // masqué par un ancêtre qui coupe (overflow hidden) ?
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      const s = cs(e);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const p = e.getBoundingClientRect();
        if (r.right <= p.left + 1 || r.left >= p.right - 1 || r.bottom <= p.top + 1 || r.top >= p.bottom - 1) return false;
      }
    }
    return true;
  }
  const inScroller = el => {
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      const s = cs(e);
      if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && e.scrollWidth > e.clientWidth + 1) return e;
    }
    return null;
  };
  const inFixed = el => { for (let e = el; e && e !== document.body; e = e.parentElement) { const p = cs(e).position; if (p === 'fixed' || p === 'sticky') return e; } return null; };
  const ignored = el => el.closest('[data-audit-ignore], .visually-hidden, .sr-only, script, style, template, option');

  // R1
  const sw = document.documentElement.scrollWidth;
  if (sw > vw + 1) issues.push({ type: 'R1 défilement horizontal', sel: 'page', detail: `largeur ${sw}px > écran ${vw}px` });

  // Fenêtre ouverte (modale, menu mobile) : la page derrière est inactive, on ne contrôle que la fenêtre
  const dlg = [...document.querySelectorAll('[role=dialog][aria-modal=true]')].filter(d => { const r = d.getBoundingClientRect(); return visible(d) && r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh; }).pop();
  const scope = dlg ? (dlg.closest('.overlay') || dlg) : document.body;
  const all = [...scope.querySelectorAll('*')].filter(el => !ignored(el));
  const vis = all.filter(visible);

  // R2 débordement hors écran
  // rectangle réellement visible : coupé par les ancêtres qui masquent leur débordement (overflow, svg)
  function clipRect(el) {
    const r = el.getBoundingClientRect(); let L = r.left, R = r.right;
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      const s = cs(e);
      if (s.overflowX !== 'visible' || e.tagName.toLowerCase() === 'svg') { const p = e.getBoundingClientRect(); L = Math.max(L, p.left); R = Math.min(R, p.right); }
    }
    return { left: L, right: R };
  }
  for (const el of vis) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    const r = clipRect(el);
    if ((r.right > vw + 1 || r.left < -1) && !inScroller(el)) {
      // ne signaler que l'élément le plus haut qui déborde
      const par = el.parentElement; const pr = par && clipRect(par);
      if (par && visible(par) && (pr.right > vw + 1 || pr.left < -1) && !inScroller(par)) continue;
      add('R2 déborde de l\'écran', el, `de ${Math.round(r.left)} à ${Math.round(r.right)} px (écran ${vw})`);
    }
  }

  // R3 chevauchements : « atomes » = feuilles, médias et contrôles ; on remonte un atome positionné en absolu
  // jusqu'à son bloc du flux normal (la carte, la vignette…), pour comparer des boîtes du flux entre elles.
  const ATOM = 'video,img,svg,canvas,iframe,button,a,input,select,textarea,label,[role=button]';
  const atoms = vis.filter(el => el.matches(ATOM) || (el.children.length === 0 && (el.innerText || '').trim()))
    .filter(el => !el.closest('svg') || el.tagName.toLowerCase() === 'svg')
    .filter(el => !(el.closest(ATOM) && el.closest(ATOM) !== el));
  const flowBox = el => {
    let box = el;
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const p = cs(e).position;
      if (p === 'fixed' || p === 'sticky') return null; // calques, barres collantes, fenêtres : hors comparaison
      if (p === 'absolute') box = e.parentElement || e;
    }
    return box;
  };
  const items = [];
  for (const a of atoms) {
    const b = flowBox(a); if (!b || !visible(b)) continue;
    const rs = cs(b).display === 'inline' ? [...b.getClientRects()] : [b.getBoundingClientRect()];
    items.push({ a, b, rs, r: b.getBoundingClientRect() });
  }
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const A = items[i], B = items[j];
      if (A.b === B.b || A.b.contains(B.b) || B.b.contains(A.b)) continue;
      let w = 0, h = 0;
      for (const ra of A.rs) for (const rb of B.rs) {
        const ww = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), hh = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (ww > 3 && hh > 3 && ww * hh > w * h) { w = ww; h = hh; }
      }
      if (w > 3 && h > 3) add('R3 chevauchement', A.b, `recouvre ${describe(B.b)} (${Math.round(w)}×${Math.round(h)} px)`);
    }
  }

  // R4 texte coupé / qui sort de son cadre
  for (const el of vis) {
    if (el.matches('video,img,svg,canvas,iframe,input,select,textarea,html,body')) continue;
    const s = cs(el);
    const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (!hasText) continue;
    const over = el.scrollWidth - el.clientWidth;
    if (over > 2 && el.clientWidth > 0) {
      if (s.textOverflow === 'ellipsis' && el.closest('[title]')) continue; // coupure volontaire avec texte complet au survol
      if ((s.overflowX === 'auto' || s.overflowX === 'scroll')) continue;
      add('R4 texte coupé', el, `${over}px de texte ${s.overflowX === 'visible' ? 'sortent du cadre' : 'masqués'}${s.textOverflow === 'ellipsis' ? ' (points de suspension sans infobulle)' : ''}`);
    }
  }

  // R5 lisibilité
  for (const el of vis) {
    const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (!hasText) continue;
    const fs = parseFloat(cs(el).fontSize);
    if (fs < 12) add('R5 texte trop petit', el, `${fs}px`);
  }

  // R8 en-tête sur une seule ligne
  for (const h of document.querySelectorAll('.os-bandnav,.os-top>div,.mb')) {
    if (!visible(h)) continue;
    const rs = [...h.querySelectorAll(':scope > *, :scope nav > *, :scope .l > *, :scope > div > *')].map(x => x.getBoundingClientRect()).filter(r => r.width && r.height);
    if (rs.length < 2) continue;
    const minB = Math.min(...rs.map(r => r.bottom));
    if (rs.some(r => r.top >= minB - 1)) add('R8 en-tête sur deux lignes', h, 'la navigation passe à la ligne : elle devrait basculer en menu burger');
  }

  // R6 / R7 contrôles
  const ctrls = vis.filter(el => el.matches('button,a[href],[role=button],input:not([type=hidden]),select,textarea,summary') && !el.disabled);
  for (const el of ctrls) {
    const r = el.getBoundingClientRect();
    const inline = el.tagName === 'A' && cs(el).display === 'inline' && el.closest('p,li,small,span') && !el.closest('nav');
    let min = Math.min(r.width, r.height);
    const lab = el.matches('input[type=checkbox],input[type=radio]') && el.closest('label');
    if (lab) { const lr = lab.getBoundingClientRect(); min = Math.min(lr.width, lr.height); }
    if (!inline) {
      if (min < 24) add('R7 cible < 24px', el, `${Math.round(r.width)}×${Math.round(r.height)} px`);
      else if (opts.touch && el.matches('button,[role=button],a.btn,a[class*=btn],a[class*=cta]') && r.height < 44 && !el.closest('[data-audit-dense]'))
        add('R7 cible tactile < 44px', el, `${Math.round(r.width)}×${Math.round(r.height)} px`);
    }
    // R6 : centre réellement atteignable ?
    if (inScroller(el)) continue;
    const fixedHost = inFixed(el);
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r2 = el.getBoundingClientRect();
    const fr = cs(el).display === 'inline' ? el.getClientRects()[0] : r2;
    const pts = [[fr.left + fr.width / 2, fr.top + fr.height / 2]];
    let ok = false, hit = null;
    for (const [x, y] of pts) {
      if (x < 0 || y < 0 || x > vw || y > vh) { ok = true; continue; }
      hit = document.elementFromPoint(x, y);
      if (hit && (hit === el || el.contains(hit) || hit.contains(el) && hit.tagName === 'LABEL' || (hit.closest('label') && hit.closest('label').contains(el)))) ok = true;
    }
    if (!ok && hit && !(fixedHost && fixedHost.contains(hit))) add('R6 CTA recouvert', el, `cliquer au centre touche ${describe(hit)}`);
  }
  window.scrollTo(0, 0);
  return issues;
}
