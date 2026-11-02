const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const { calculateOrbitLayout } = require('../public/js/home-orbit');

const homeView = path.join(__dirname, '..', 'views', 'pages', 'home.ejs');

function organization(id, name, logoPath = null, code = `ORG-${id}`, type = 'college_council') {
  return {
    id,
    name,
    logo_path: logoPath,
    organization_code: code,
    organization_type: code === 'SSC' ? 'central_council' : type,
  };
}

async function renderHome(organizations, overrides = {}) {
  return ejs.renderFile(homeView, {
    currentUser: null,
    organizations,
    upcomingActivities: [],
    heroOrganization: null,
    publicDocuments: [],
    homeContentUnavailable: false,
    ...overrides,
  });
}

test('landing page hero reflects active organization count', async () => {
  const rendered = await renderHome([
    { ...organization(1, 'Department Council', '/uploads/department.webp', 'DEPT'), cover_path: '/uploads/department-cover.webp' },
    { ...organization(2, 'Supreme Student Council', '/uploads/ssc.png', 'SSC'), organization_type: 'central_council' },
    organization(3, 'Arts and Culture Club', null, 'CLUB', 'club'),
  ]);

  assert.doesNotMatch(rendered, /id="organizations-title"|class="landing-directory"/);
  const hero = rendered.match(/<section class="hero-section"[\s\S]*?<\/section>/)?.[0];
  assert.ok(hero);
  assert.match(hero, /New[\s\S]*?·[\s\S]*?Academic Year 2026–2027[\s\S]*?→/);
  assert.match(hero, /Connected campus\.[\s\S]*Empowered[\s\S]*organizations\./);
  assert.match(hero, /Discover student organizations, connect with their officers, explore campus events, and access official organizational resources, all through one centralized platform\./);
  assert.match(hero, /class="org-trust-stack"/);
  assert.equal((hero.match(/class="avatar-img"/g) || []).length, 3);
  assert.match(hero, /Centralized for <strong>3 student orgs<\/strong>/);
  assert.match(hero, /href="\/student\/organizations">Explore Organizations<\/a>/);
  assert.match(hero, /For Students/);
  assert.match(hero, /href="\/login">Organization Workspace<\/a>/);
  assert.match(hero, /For Student Leaders/);
  assert.match(hero, /hero-device--ipad[\s\S]*?src="\/images\/hero-showcase\/devices\/iPad-light\.png"[\s\S]*?src="\/images\/hero-showcase\/devices\/iPad-dark\.png"/);
  assert.match(hero, /hero-device--iphone[\s\S]*?src="\/images\/hero-showcase\/devices\/iPhone-light\.png"[\s\S]*?src="\/images\/hero-showcase\/devices\/iPhone-dark\.png"/);
  assert.doesNotMatch(hero, /hero-device__screen-window|hero-device__frame|organization-directory\.png/);
  assert.match(hero, /MEET CSPC ORBIT[\s\S]*?Your campus, connected in every screen\.[\s\S]*?Discover student organizations, explore campus activities, connect with officers, and access official organizational resources through one connected platform\./);
  assert.match(hero, /Organization Management[\s\S]*?Events &amp; Activities[\s\S]*?Student Leadership[\s\S]*?Official Organization Resources/);
  assert.match(hero, /href="\/student\/organizations">Explore Organizations<\/a>/);
  assert.doesNotMatch(hero, /hero-showcase__|data-hero-showcase/);
  assert.doesNotMatch(hero, /hero-orbital/);
});

test('hero workspace CTA uses only an active authorized membership destination', async () => {
  const membership = {
    organization_id: 17,
    membership_status: 'active',
    organization_status: 'active',
    membership_role: 'officer',
  };
  const authorized = await renderHome([], {
    currentUser: { roles: ['student'], memberships: [membership] },
  });
  const noActiveMembership = await renderHome([], {
    currentUser: {
      roles: ['student'],
      memberships: [{ ...membership, membership_status: 'inactive' }],
    },
  });
  const systemAdmin = await renderHome([], {
    currentUser: { roles: ['system_admin'], memberships: [membership] },
  });

  assert.match(authorized, /href="\/organizations\/17\/workspace">Organization Workspace<\/a>/);
  assert.match(noActiveMembership, /href="\/student\/organizations">Organization Workspace<\/a>/);
  assert.match(systemAdmin, /href="\/student\/organizations">Organization Workspace<\/a>/);
});

test('hero background accepts a replaceable decorative image source', async () => {
  const defaultRendered = await renderHome([organization(1, 'Supreme Student Council', '/uploads/ssc.png', 'SSC')]);
  const rendered = await renderHome([], { heroBackgroundImage: '/uploads/campus-cover.webp' });
  const defaultHero = defaultRendered.match(/<section class="hero-section"[\s\S]*?<\/section>/)?.[0];
  const hero = rendered.match(/<section class="hero-section"[\s\S]*?<\/section>/)?.[0];
  const fs = require('node:fs');
  const showcaseCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'hero-showcase.css'), 'utf8');

  assert.ok(defaultHero);
  assert.match(defaultHero, /class="hero-background__image" src="[^"]+"/);
  assert.ok(hero);
  assert.match(hero, /class="hero-background" aria-hidden="true">\s*<img class="hero-background__image" src="\/uploads\/campus-cover\.webp" alt="" fetchpriority="high" decoding="async">\s*<canvas class="hero-background__gradient-ascii" data-hero-gradient-ascii aria-hidden="true"><\/canvas>\s*<\/div>/);
  assert.match(showcaseCss, /\.hero-background__image\s*\{[^}]*object-fit:\s*cover;[^}]*filter:\s*saturate\(0\.58\) contrast\(0\.94\) brightness\(0\.62\);/);
  assert.match(showcaseCss, /\.hero-background__image\s*\{[^}]*object-position:\s*center;/);
  assert.match(showcaseCss, /\.hero-background__image\s*\{[^}]*z-index:\s*0;/);
  assert.match(showcaseCss, /html\[data-theme="light"\]\s+\.hero-background__image\s*\{\s*filter:\s*saturate\(0\.86\) contrast\(1\) brightness\(1\);/);
  assert.match(showcaseCss, /html\[data-theme="light"\]\s+\.hero-background::before\s*\{[^}]*background-image:\s*[\s\S]*?rgb\(239 246 255 \/ 12%\)[\s\S]*?rgb\(239 246 255 \/ 8%\)/);
  assert.match(showcaseCss, /\.hero-background__gradient-ascii\s*\{[^}]*position:\s*absolute;[^}]*z-index:\s*1;[^}]*inset:\s*0;[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*opacity:\s*0\.5;[^}]*pointer-events:\s*none;/);
  assert.match(showcaseCss, /html\[data-theme="light"\]\s+\.hero-background__gradient-ascii\s*\{\s*z-index:\s*3;\s*opacity:\s*0\.82;/);
  assert.doesNotMatch(showcaseCss, /html\[data-theme="light"\]\s+\.hero-copy::before/);
  assert.match(showcaseCss, /html\[data-theme="light"\]\s+\.hero-title\s*\{\s*color:\s*#172033;/);
  assert.match(showcaseCss, /html\[data-theme="light"\]\s+\.hero-lead,[\s\S]*?html\[data-theme="light"\]\s+\.trust-label\s*\{\s*color:\s*#334155;/);
  assert.match(showcaseCss, /\.hero-background::before\s*\{[^}]*z-index:\s*2;/);
  assert.doesNotMatch(showcaseCss, /\.hero-background::after\b|hero-background__texture/);
  assert.match(showcaseCss, /\.hero-background::before\s*\{[^}]*z-index:\s*2;[^}]*background-image:/);
  const gradientAsciiScript = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'hero-gradient-ascii.js'), 'utf8');
  const publicController = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'public.controller.js'), 'utf8');
  assert.match(publicController, /extraScripts:\s*\['\/js\/hero-gradient-ascii\.js'\]/);
  assert.match(gradientAsciiScript, /getContext\(["']webgl2["'],\s*\{[^}]*alpha:\s*true/);
  assert.match(gradientAsciiScript, /DEFAULT_COLORS = \["#24466F",\s*"#315F91",\s*"#407DB5",\s*"#609BD0"\]/);
  assert.match(gradientAsciiScript, /LIGHT_THEME_COLORS = \["#6087b1",\s*"#97b8d6",\s*"#bad4ec",\s*"#d9eafa"\]/);
  assert.match(gradientAsciiScript, /vec3 ink = mix\(visible, vec3\(0\.06, 0\.28, 0\.82\), 0\.78\)/);
  assert.match(gradientAsciiScript, /colors:\s*DEFAULT_COLORS/);
  assert.match(gradientAsciiScript, /SETTINGS\.colors = lightMode \? LIGHT_THEME_COLORS : DEFAULT_COLORS/);
  assert.match(gradientAsciiScript, /themeObserver\.observe\(document\.documentElement/);
  assert.match(gradientAsciiScript, /shape:\s*SHAPES\.rise/);
  assert.match(gradientAsciiScript, /vec2 center = vec2\(0\.04 \* sin\(time \* 0\.45\) \* wide, 0\.12\)/);
  assert.match(gradientAsciiScript, /vec2 radius = vec2\(0\.9 \* wide, 0\.72 \* \(1\.0 \+ 0\.04 \* sin\(time \* 0\.8\)\)\)/);
  assert.match(gradientAsciiScript, /characters:\s*"•"/);
  assert.match(gradientAsciiScript, /cellSize:\s*10/);
  assert.match(gradientAsciiScript, /density:\s*0\.02/);
  assert.match(gradientAsciiScript, /glyphOpacity:\s*0\.65/);
  assert.match(gradientAsciiScript, /clickEffect:\s*CLICK_EFFECTS\.wave/);
  assert.match(gradientAsciiScript, /prefers-reduced-motion:\s*reduce/);
  assert.match(gradientAsciiScript, /SETTINGS\.intro && !motionQuery\.matches/);
  assert.match(gradientAsciiScript, /if \(!motionQuery\.matches && introClock < 1\)/);
  assert.match(gradientAsciiScript, /WebGL2 is unavailable; the existing hero image remains visible/);
  assert.match(gradientAsciiScript, /IntersectionObserver/);
  assert.match(gradientAsciiScript, /resizeObserver\.observe\(container\)/);
  assert.match(gradientAsciiScript, /webglcontextlost/);
  assert.doesNotMatch(publicController, /hero-dither\.js/);
  assert.match(showcaseCss, /\.hero-background\s*\{[^}]*inset:\s*0;[^}]*pointer-events:\s*none;/);
  assert.match(showcaseCss, /--hero-showcase-viewport-height:\s*clamp\(390px,\s*42vw,\s*600px\)/);
  assert.match(showcaseCss, /--hero-showcase-chrome-height:\s*52px/);
  assert.match(showcaseCss, /--hero-background-bottom-offset:\s*calc\(\s*var\(--hero-showcase-viewport-height\)\s*\+\s*var\(--hero-showcase-chrome-height\)\s*\+\s*2px\s*\+\s*var\(--hero-section-bottom-space\)\s*\)/);
  assert.match(showcaseCss, /\.hero-background\s*\{[\s\S]*?-webkit-mask-image:\s*linear-gradient\([\s\S]*?#fff 0%[\s\S]*?rgb\(255 255 255 \/ 78%\)[\s\S]*?rgb\(255 255 255 \/ 28%\)[\s\S]*?transparent[\s\S]*?var\(--hero-background-fade-overlap\)/);
  assert.match(showcaseCss, /\.hero-background\s*\{[\s\S]*?mask-mode:\s*alpha;[^}]*mask-repeat:\s*no-repeat;[^}]*-webkit-mask-repeat:\s*no-repeat;/);
  assert.doesNotMatch(showcaseCss, /\.hero-section::after\s*\{/);
  assert.match(showcaseCss, /\.hero-section > \.container\s*\{[^}]*z-index:\s*2;/);
  assert.match(showcaseCss, /\.hero-product-showcase\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0,\s*1\.2fr\)\s+minmax\(300px,\s*0\.8fr\);/);
  assert.match(showcaseCss, /\.hero-device-stage\s*\{[^}]*aspect-ratio:\s*800\s*\/\s*578;/);
  assert.match(showcaseCss, /\.hero-device__image\s*\{[^}]*display:\s*block;[^}]*width:\s*100%;[^}]*height:\s*auto;[^}]*object-fit:\s*contain;/);
  assert.match(showcaseCss, /\.hero-device__image--dark\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*visibility:\s*hidden;/);
  assert.match(showcaseCss, /html\[data-theme="dark"\]\s+\.hero-device__image--light\s*\{\s*visibility:\s*hidden;/);
  assert.match(showcaseCss, /html\[data-theme="dark"\]\s+\.hero-device__image--dark\s*\{\s*visibility:\s*visible;/);
  assert.doesNotMatch(showcaseCss, /hero-device__screen-window|hero-device__frame/);
  assert.match(showcaseCss, /\.hero-device--ipad\s*\{[^}]*width:\s*96%;[^}]*filter:\s*drop-shadow/);
  assert.match(showcaseCss, /\.hero-device--iphone\s*\{[^}]*top:\s*42%;[^}]*right:\s*-2%;[^}]*width:\s*26%;/);
  assert.doesNotMatch(showcaseCss, /@media \(max-width: 700px\)[\s\S]*?\.hero-device--iphone\s*\{/);
  assert.doesNotMatch(showcaseCss, /\.hero-device-stage\s*\{[^}]*perspective|\.hero-device\s*\{[^}]*transform/);
  assert.doesNotMatch(showcaseCss, /hero-showcase__/);
  assert.match(showcaseCss, /--hero-background-fade-start:\s*330px;[^}]*--hero-background-fade-height:\s*420px;[^}]*--hero-background-fade-midpoint-one:\s*130px;[^}]*--hero-background-fade-midpoint-two:\s*300px;[^}]*--hero-background-fade-overlap:\s*90px;/);
  assert.match(showcaseCss, /@media \(max-width: 1024px\)\s*\{\s*\.hero-section\s*\{[^}]*--hero-showcase-viewport-height:\s*clamp\(350px,\s*50vw,\s*510px\);[^}]*--hero-background-fade-start:\s*300px;[^}]*--hero-background-fade-height:\s*390px;[^}]*--hero-background-fade-midpoint-one:\s*120px;[^}]*--hero-background-fade-midpoint-two:\s*280px;[^}]*--hero-background-fade-overlap:\s*90px;/);
  assert.match(showcaseCss, /@media \(max-width: 700px\)\s*\{\s*\.hero-section\s*\{[^}]*--hero-showcase-viewport-height:\s*clamp\(330px,\s*96vw,\s*430px\);[^}]*--hero-showcase-chrome-height:\s*46px;[^}]*--hero-section-bottom-space:\s*36px;[^}]*--hero-background-fade-start:\s*280px;[^}]*--hero-background-fade-height:\s*360px;[^}]*--hero-background-fade-midpoint-one:\s*110px;[^}]*--hero-background-fade-midpoint-two:\s*260px;[^}]*--hero-background-fade-overlap:\s*80px;/);
  assert.match(showcaseCss, /@media \(max-width: 420px\)\s*\{\s*\.hero-section\s*\{[^}]*--hero-showcase-viewport-height:\s*330px;[^}]*--hero-background-fade-start:\s*250px;[^}]*--hero-background-fade-height:\s*330px;[^}]*--hero-background-fade-midpoint-one:\s*100px;[^}]*--hero-background-fade-midpoint-two:\s*240px;[^}]*--hero-background-fade-overlap:\s*80px;/);
});

test('landing hero background is full-bleed behind the fixed navigation', () => {
  const fs = require('node:fs');
  const layoutTemplate = fs.readFileSync(path.join(__dirname, '..', 'views', 'layouts', 'main.ejs'), 'utf8');
  const layoutCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'layout.css'), 'utf8');
  const showcaseCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'hero-showcase.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'responsive.css'), 'utf8');

  assert.match(layoutTemplate, /isLandingPage \? ' container--landing'/);
  assert.match(layoutCss, /\.container--landing\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;[^}]*margin:\s*0;[^}]*padding:\s*0;/);
  assert.match(showcaseCss, /\.hero-section\s*\{[^}]*width:\s*100%;[^}]*margin:\s*0;[^}]*padding:\s*160px 0 40px;[^}]*overflow:\s*hidden;/);
  assert.match(showcaseCss, /\.site-header:not\(\.site-header--landing\) \+ main\.container--landing \.hero-section\s*\{\s*padding-top:\s*72px;/);
  assert.doesNotMatch(showcaseCss.match(/\.hero-section\s*\{[^}]*\}/)?.[0] || '', /\btop\s*:/);
  assert.match(showcaseCss, /\.hero-background\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;/);
  assert.match(showcaseCss, /\.hero-background::before\s*\{[^}]*inset:\s*0;[^}]*pointer-events:\s*none;/);
  assert.match(responsiveCss, /@media \(max-width: 640px\)\s*\{\s*\.hero-section\s*\{[^}]*padding:\s*148px 0 36px;/);
  assert.match(layoutCss, /\.site-header--landing:not\(\.is-scrolled\)\s*\{[^}]*top:\s*3%;/);
});

test('hero trust stack shows avatars and the total active organization count', async () => {
  const fs = require('node:fs');
  const rendered = await renderHome([
    organization(1, 'Supreme Student Council', '/uploads/ssc.png', 'SSC'),
    organization(2, 'Arts Council', '/uploads/arts.png', 'ARTS'),
    organization(3, 'Science Council', '/uploads/science.png', 'SCI'),
    organization(4, 'Engineering Council', '/uploads/engineering.png', 'ENG'),
    organization(5, 'Culture Club', '/uploads/culture.png', 'CULTURE', 'club'),
    organization(6, 'Music Club', '/uploads/music.png', 'MUSIC', 'club'),
    organization(7, 'Photography Club', '/uploads/photo.png', 'PHOTO', 'club'),
  ]);
  const hero = rendered.match(/<section class="hero-section"[\s\S]*?<\/section>/)?.[0];

  assert.ok(hero);
  assert.equal((hero.match(/class="avatar-img"/g) || []).length, 3);
  assert.match(hero, /class="avatar-badge"[^>]*aria-label="4 more organizations"[^>]*>\s*\+4\s*<\/div>/);
  assert.match(hero, /class="avatar-group"[\s\S]*?<\/div>\s*<span class="trust-label">\s*Centralized for <strong>7 student orgs<\/strong>/);

  const showcaseCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'hero-showcase.css'), 'utf8');
  assert.match(showcaseCss, /\.hero-copy\s*\{[^}]*margin-inline:\s*auto;[^}]*text-align:\s*center;/);
  assert.match(showcaseCss, /\.hero-title\s*\{[^}]*margin:\s*0 auto 20px;/);
  assert.match(showcaseCss, /\.hero-lead\s*\{[^}]*margin:\s*16px auto 24px;/);
  assert.match(showcaseCss, /\.hero-cta-group\s*\{[^}]*justify-content:\s*center;/);
  assert.match(showcaseCss, /\.org-trust-stack\s*\{[^}]*flex-direction:\s*row;[^}]*align-items:\s*center;/);
  assert.match(showcaseCss, /\.org-trust-stack\s*\{[^}]*justify-content:\s*center;/);
  assert.match(showcaseCss, /\.trust-label\s*\{[^}]*font-size:\s*0\.85rem;[^}]*color:\s*rgb\(220 227 238 \/ 76%\);/);
  assert.match(showcaseCss, /\.badge-pill\s*\{[^}]*border:\s*1px solid var\(--color-border-strong\);[^}]*background:\s*var\(--color-surface-secondary\);[^}]*color:\s*var\(--color-text\);/);
});

test('hero showcase uses separate complete mockup assets for each theme', async () => {
  const rendered = await renderHome([]);
  const hero = rendered.match(/<section class="hero-section"[\s\S]*?<\/section>/)?.[0];
  const fs = require('node:fs');
  const headTemplate = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'head.ejs'), 'utf8');

  assert.ok(hero);
  for (const asset of ['iPad-light.png', 'iPad-dark.png', 'iPhone-light.png', 'iPhone-dark.png']) {
    assert.ok(hero.includes(`/images/hero-showcase/devices/${asset}`));
  }
  assert.match(headTemplate, /src="\/js\/theme-init\.js"/);
});

test('landing page keeps unavailable and empty organization states', async () => {
  const empty = await renderHome([]);
  assert.match(empty, /There are no upcoming published events to display right now/);
  assert.doesNotMatch(empty, /No active student organizations are available to display right now/);

  const unavailable = await renderHome([], { homeContentUnavailable: true });
  assert.match(unavailable, /Published events are temporarily unavailable/);
  assert.doesNotMatch(unavailable, /Organization listings are temporarily unavailable/);
});

test('landing page event previews link to supplied public records', async () => {
  const rendered = await renderHome([organization(4, 'College Council', null, 'CCS-SC')], {
    heroOrganization: organization(4, 'College Council', '/uploads/council.jpg', 'CCS-SC'),
    upcomingActivities: [{
      id: 23,
      title: 'Campus Assembly',
      organization_name: 'College Council',
      start_at: '2026-11-01T09:00:00.000Z',
      location: 'Main Hall',
    }],
  });

  assert.match(rendered, /href="\/student\/activities\/23">/);
  assert.match(rendered, /Campus Assembly/);
});

test('orbit layout fits and places every organization at desktop, tablet, and mobile widths', () => {
  for (const width of [280, 390, 768, 1280]) {
    const count = 24;
    const layout = calculateOrbitLayout(count, width);
    const placed = layout.tracks.flatMap((track) => track.items);

    assert.equal(placed.length, count, `all ${count} items fit at ${width}px`);
    assert.ok(layout.itemSize >= 16);
    assert.ok(layout.tracks.every((track) => track.radiusX + layout.itemSize / 2 <= width / 2 - 10));
    assert.ok(layout.tracks.every((track) => track.radiusY + layout.itemSize / 2 <= (width / 2.1) / 2 - 10));
    assert.equal(new Set(placed.map((item) => item.index)).size, count);
  }
});

test('orbit layout handles a large organization list without dropping entries', () => {
  const layout = calculateOrbitLayout(75, 620);
  assert.equal(layout.tracks.flatMap((track) => track.items).length, 75);
});

test('typical organization count follows one wide elliptical path', () => {
  const layout = calculateOrbitLayout(7, 940, 448);
  assert.equal(layout.tracks.length, 1);
  assert.ok(layout.tracks[0].radiusX > layout.tracks[0].radiusY);
});

test('landing page non-hero sections use shared scrolled navbar width and centering', () => {
  const fs = require('node:fs');
  const layoutCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'layout.css'), 'utf8');
  const variablesCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'variables.css'), 'utf8');

  assert.match(variablesCss, /--landing-header-width:\s*1300px;/);
  assert.match(layoutCss, /\.page-home\s*>\s*\.section\s*\{[^}]*width:\s*min\(var\(--landing-header-width\),\s*88vw\);/);
  assert.match(layoutCss, /\.page-home\s*>\s*\.section\s*\{[^}]*margin-inline:\s*auto;/);
  assert.doesNotMatch(layoutCss, /\.landing-hero\s*\{[^}]*width:\s*min\(var\(--landing-header-width\)/);
});

test('landing sections use shared spacing and align on mobile', () => {
  const fs = require('node:fs');
  const pagesCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'pages.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'responsive.css'), 'utf8');

  assert.match(pagesCss, /\.page-home\s*>\s*\.section\s*\{\s*margin-top:\s*calc\(var\(--section-space\)\s*\*\s*2\);/);
  assert.match(pagesCss, /\.landing-section-heading\s*\{[^}]*gap:\s*var\(--gap\);[^}]*margin-bottom:\s*var\(--gap\);/);
  assert.match(pagesCss, /\.landing-event-grid\s*\{[^}]*gap:\s*var\(--gap\);/);
  assert.match(pagesCss, /\.landing-community\s*\{[^}]*align-items:\s*start;[^}]*gap:\s*var\(--card-padding-large\);[^}]*padding:\s*var\(--card-padding-large\);/);
  assert.match(pagesCss, /\.page-home\s*>\s*\.landing-about\s*\{[^}]*max-width:\s*100%;/);
  assert.match(responsiveCss, /@media \(max-width: 640px\)\s*\{[\s\S]*?\.landing-event-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
});
