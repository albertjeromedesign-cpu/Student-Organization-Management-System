const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const { calculateOrbitLayout } = require('../public/js/home-orbit');

const homeView = path.join(__dirname, '..', 'views', 'pages', 'home.ejs');
const placeholder = '/images/organization-logo-placeholder.svg';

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

test('landing page previews active organizations with the Supreme Student Council first', async () => {
  const rendered = await renderHome([
    { ...organization(1, 'Department Council', '/uploads/department.webp', 'DEPT'), cover_path: '/uploads/department-cover.webp' },
    { ...organization(2, 'Supreme Student Council', '/uploads/ssc.png', 'SSC'), organization_type: 'central_council' },
    organization(3, 'Arts and Culture Club', null, 'CLUB', 'club'),
  ]);

  assert.equal((rendered.match(/class="landing-organization-card"/g) || []).length, 3);
  assert.ok(rendered.indexOf('href="/student/organizations/2"') < rendered.indexOf('href="/student/organizations/1"'));
  assert.match(rendered, /href="\/student\/organizations\/2"[\s\S]*?Supreme Student Council/);
  assert.match(rendered, /href="\/student\/organizations\/1"[\s\S]*?Department Council/);
  assert.match(rendered, new RegExp(`src="${placeholder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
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
  assert.match(hero, /data-hero-showcase-wall="desktop"/);
  assert.match(hero, /data-hero-showcase-wall="mobile"/);
  assert.equal((hero.match(/class="hero-showcase"/g) || []).length, 1);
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

test('hero trust stack shows the remaining active organization count', async () => {
  const rendered = await renderHome([
    organization(1, 'Supreme Student Council', '/uploads/ssc.png', 'SSC'),
    organization(2, 'Arts Council', '/uploads/arts.png', 'ARTS'),
    organization(3, 'Science Council', '/uploads/science.png', 'SCI'),
    organization(4, 'Engineering Council', '/uploads/engineering.png', 'ENG'),
    organization(5, 'Culture Club', '/uploads/culture.png', 'CULTURE', 'club'),
  ]);
  const hero = rendered.match(/<section class="hero-section"[\s\S]*?<\/section>/)?.[0];

  assert.ok(hero);
  assert.equal((hero.match(/class="avatar-img"/g) || []).length, 3);
  assert.match(hero, /class="avatar-badge"[^>]*>\s*\+2\s*<\/div>/);
  assert.match(hero, /Centralized for <strong>5 student orgs<\/strong>/);
});

test('hero showcase uses replaceable desktop and mobile interface screenshots', () => {
  const fs = require('node:fs');
  const root = path.join(__dirname, '..', 'public', 'images', 'hero-showcase');
  const assets = [
    'organization-directory.png',
    'campus-events.png',
    'organization-profile.png',
    'officer-directory.png',
    'organization-documents.png',
  ];

  for (const platform of ['desktop', 'mobile']) {
    for (const asset of assets) {
      const file = fs.readFileSync(path.join(root, platform, asset));
      assert.equal(file.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${platform}/${asset} is a PNG`);
    }
  }
});

test('landing page keeps unavailable and empty organization states', async () => {
  const empty = await renderHome([]);
  assert.match(empty, /No active student organizations are available to display right now/);
  assert.match(empty, /There are no upcoming published events to display right now/);

  const unavailable = await renderHome([], { homeContentUnavailable: true });
  assert.match(unavailable, /Organization listings are temporarily unavailable/);
  assert.match(unavailable, /Published events are temporarily unavailable/);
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
