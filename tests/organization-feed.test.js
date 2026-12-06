const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ejs = require('ejs');
const { pool } = require('../config/database');
const authorizationPolicy = require('../services/organization-authorization-policy');
const academicYearService = require('../services/organization-academic-year.service');
const resourceYearService = require('../services/organization-resource-year.service');
const auditService = require('../services/audit.service');
const feedService = require('../services/organization-feed.service');
const feedController = require('../controllers/organization-feed.controller');
const { validateOrganizationImage, MAX_ORGANIZATION_IMAGE_BYTES } = require('../utils/organization-branding');

const root = path.join(__dirname, '..');

function makeConnection(execute) {
  return {
    execute,
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
  };
}

function installManagementMocks(t, {
  isAdmin = false,
  activeMembershipId = 12,
  assignmentYear = 2026,
  currentYear = 2026,
  post = null,
} = {}) {
  const state = {
    post: post ? { ...post } : null,
    nextPostId: 25,
    audits: [],
    inserts: [],
    updates: [],
    deleted: false,
  };
  const connection = makeConnection(async (sql, params = []) => {
    if (sql.includes('SELECT id FROM organizations')) return [[{ id: Number(params[0]) }], []];
    if (sql.includes('INSERT INTO organization_posts')) {
      state.inserts.push({ sql, params });
      state.post = {
        id: state.nextPostId,
        organization_id: Number(params[0]),
        academic_year_id: Number(params[1]),
        author_user_id: Number(params[2]),
        content: params[3],
        image_path: params[4],
        deleted_at: null,
      };
      return [{ insertId: state.nextPostId }, []];
    }
    if (sql.includes('SELECT id, academic_year_id, image_path')) {
      return [[
        state.post
        && Number(state.post.id) === Number(params[0])
        && Number(state.post.organization_id) === Number(params[1])
        && !state.post.deleted_at
          ? {
            id: state.post.id,
            academic_year_id: state.post.academic_year_id,
            image_path: state.post.image_path,
          }
          : null,
      ].filter(Boolean), []];
    }
    if (sql.includes('SET deleted_at = CURRENT_TIMESTAMP')) {
      state.deleted = true;
      state.post.deleted_at = new Date();
      return [{ affectedRows: 1 }, []];
    }
    if (sql.includes('UPDATE organization_posts')) {
      state.updates.push({ sql, params });
      state.post.content = params[0];
      state.post.image_path = params[1];
      return [{ affectedRows: 1 }, []];
    }
    return [[], []];
  });

  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(authorizationPolicy, 'isActiveSystemAdministrator', async () => isAdmin);
  t.mock.method(authorizationPolicy, 'getActiveOrganizationMembershipId', async () => activeMembershipId);
  t.mock.method(academicYearService, 'getCurrentOrganizationYearAssignment', async () => (
    assignmentYear === null
      ? null
      : { academic_year_id: assignmentYear, position_title: 'President', membership_role: 'president' }
  ));
  t.mock.method(resourceYearService, 'getOrganizationYearIdForResource', async ({ requestedAcademicYearId }) => (
    requestedAcademicYearId ? Number(requestedAcademicYearId) : currentYear
  ));
  t.mock.method(resourceYearService, 'assertOrganizationResourceMutationAllowed', async (
    executor,
    { academicYearId }
  ) => {
    if (!isAdmin && Number(academicYearId) !== Number(currentYear)) {
      throw Object.assign(new Error('Only current academic-year posts can be changed.'), { status: 403 });
    }
  });
  t.mock.method(auditService, 'logAuditEvent', async (entry) => {
    state.audits.push(entry);
  });
  return state;
}

test('public feed queries stay organization-scoped and omit the internal author reference', async () => {
  const queries = [];
  const executor = {
    async execute(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('COUNT(*) AS total')) return [[{ total: 1 }], []];
      return [[{
        id: 8,
        academic_year_id: 2026,
        content: 'Organization update',
        image_path: null,
        created_at: new Date('2026-03-01T04:00:00Z'),
        updated_at: new Date('2026-03-01T04:00:00Z'),
        like_count: 2,
        liked_by_current_user: 1,
        author_user_id: 777,
        author_name: 'Private Officer',
      }], []];
    },
  };

  const result = await feedService.listPublishedOrganizationPosts(7, {
    page: 1,
    currentUserId: 44,
    executor,
  });

  assert.equal(result.totalCount, 1);
  assert.equal(result.posts[0].liked_by_current_user, true);
  assert.equal(result.posts[0].like_count, 2);
  assert.equal(Object.hasOwn(result.posts[0], 'author_user_id'), false);
  assert.equal(Object.hasOwn(result.posts[0], 'author_name'), false);
  assert.match(queries[1].sql, /p\.organization_id = \? AND p\.deleted_at IS NULL/);
  assert.match(queries[1].sql, /ORDER BY p\.created_at DESC, p\.id DESC/);
  assert.doesNotMatch(queries[1].sql, /author_user_id|author_name|JOIN users/i);
  assert.equal(queries[1].params[2], 7);
});

test('public feed pagination clamps empty and out-of-range pages', async () => {
  const emptyExecutor = {
    async execute(sql) {
      return sql.includes('COUNT(*) AS total') ? [[{ total: 0 }], []] : [[], []];
    },
  };
  const empty = await feedService.listPublishedOrganizationPosts(7, {
    page: 8,
    executor: emptyExecutor,
  });
  assert.deepEqual(
    { posts: empty.posts, page: empty.page, totalPages: empty.totalPages },
    { posts: [], page: 1, totalPages: 1 }
  );

  let postParams;
  const fullExecutor = {
    async execute(sql, params) {
      if (sql.includes('COUNT(*) AS total')) return [[{ total: 25 }], []];
      postParams = params;
      return [[], []];
    },
  };
  const lastPage = await feedService.listPublishedOrganizationPosts(7, {
    page: 100,
    executor: fullExecutor,
  });
  assert.equal(lastPage.page, 3);
  assert.equal(lastPage.totalPages, 3);
  assert.equal(postParams[3], 10);
  assert.equal(postParams[4], 20);
});

test('current-year assigned officers can publish immediately regardless of titles or legacy roles', async (t) => {
  const state = installManagementMocks(t);
  const result = await feedService.createOrganizationPost({
    organizationId: 7,
    actorId: 44,
    content: '  A public update\r\nfor the organization.  ',
    imagePath: null,
  });

  assert.deepEqual(result, { id: 25, academicYearId: 2026 });
  assert.deepEqual(state.inserts[0].params, [
    7,
    2026,
    44,
    'A public update\nfor the organization.',
    null,
  ]);
  assert.doesNotMatch(state.inserts[0].sql, /status|draft|approval/i);
  assert.equal(state.audits[0].action, 'organization.feed.post_published');
});

test('any current-year officer can edit another officer’s current-year post', async (t) => {
  const state = installManagementMocks(t, {
    post: {
      id: 8,
      organization_id: 7,
      academic_year_id: 2026,
      author_user_id: 900,
      content: 'Before',
      image_path: null,
      deleted_at: null,
    },
  });
  const updated = await feedService.updateOrganizationPost({
    organizationId: 7,
    postId: 8,
    actorId: 44,
    content: 'Edited by another officer',
  });

  assert.equal(state.post.content, 'Edited by another officer');
  assert.equal(updated.content, 'Edited by another officer');
  assert.equal(state.audits[0].action, 'organization.feed.post_updated');
});

test('any current-year officer can delete another officer’s current-year post', async (t) => {
  const state = installManagementMocks(t, {
    post: {
      id: 8,
      organization_id: 7,
      academic_year_id: 2026,
      author_user_id: 900,
      content: 'Before',
      image_path: null,
      deleted_at: null,
    },
  });
  await feedService.deleteOrganizationPost({
    organizationId: 7,
    postId: 8,
    actorId: 44,
  });
  assert.equal(state.deleted, true);
  assert.equal(state.audits[0].action, 'organization.feed.post_deleted');
});

test('previous-year posts remain read-only to current officers', async (t) => {
  const state = installManagementMocks(t, {
    post: {
      id: 8,
      organization_id: 7,
      academic_year_id: 2025,
      author_user_id: 900,
      content: 'Historical',
      image_path: null,
      deleted_at: null,
    },
  });

  await assert.rejects(
    feedService.updateOrganizationPost({
      organizationId: 7,
      postId: 8,
      actorId: 44,
      content: 'Attempt to change history',
    }),
    { status: 403 }
  );
  assert.equal(state.updates.length, 0);
});

test('System Admin can manage historical posts without a current-year assignment', async (t) => {
  const state = installManagementMocks(t, {
    isAdmin: true,
    assignmentYear: null,
    post: {
      id: 8,
      organization_id: 7,
      academic_year_id: 2024,
      author_user_id: 900,
      content: 'Historical',
      image_path: null,
      deleted_at: null,
    },
  });
  await feedService.updateOrganizationPost({
    organizationId: 7,
    postId: 8,
    actorId: 1,
    content: 'Admin correction',
  });
  assert.equal(state.post.content, 'Admin correction');
});

test('membership without a valid current-year assignment cannot publish', async (t) => {
  const state = installManagementMocks(t, { assignmentYear: null });
  await assert.rejects(
    feedService.createOrganizationPost({
      organizationId: 7,
      actorId: 44,
      content: 'Should not publish',
    }),
    { status: 403 }
  );
  assert.equal(state.inserts.length, 0);
});

test('likes toggle for active students and do not duplicate reactions', async (t) => {
  const likes = new Set();
  const connection = makeConnection(async (sql, params = []) => {
    if (sql.includes("r.name = 'student'")) return [[{ id: 44 }], []];
    if (sql.includes('FROM organization_posts p')) return [[{ id: 8 }], []];
    if (sql.includes('SELECT post_id FROM organization_post_likes')) {
      return [likes.has(`${params[0]}:${params[1]}`) ? [{ post_id: params[0] }] : [], []];
    }
    if (sql.includes('INSERT INTO organization_post_likes')) {
      likes.add(`${params[0]}:${params[1]}`);
      return [{ affectedRows: 1 }, []];
    }
    if (sql.includes('DELETE FROM organization_post_likes')) {
      likes.delete(`${params[0]}:${params[1]}`);
      return [{ affectedRows: 1 }, []];
    }
    if (sql.includes('COUNT(*) AS total FROM organization_post_likes')) {
      return [[{ total: likes.size }], []];
    }
    return [[], []];
  });
  t.mock.method(pool, 'getConnection', async () => connection);

  const liked = await feedService.toggleOrganizationPostLike({
    organizationId: 7,
    postId: 8,
    actorId: 44,
  });
  assert.deepEqual(liked, { liked: true, likeCount: 1 });
  const unliked = await feedService.toggleOrganizationPostLike({
    organizationId: 7,
    postId: 8,
    actorId: 44,
  });
  assert.deepEqual(unliked, { liked: false, likeCount: 0 });
  assert.equal(likes.size, 0);
});

test('like endpoint returns server-confirmed JSON while retaining its normal form redirect', async (t) => {
  t.mock.method(feedService, 'toggleOrganizationPostLike', async () => ({
    liked: true,
    likeCount: 2,
  }));
  let jsonBody;
  let redirectPath;
  let cacheControl;
  const jsonResponse = {
    set(name, value) {
      if (name === 'Cache-Control') cacheControl = value;
      return this;
    },
    json(payload) {
      jsonBody = payload;
      return this;
    },
    redirect(pathname) {
      redirectPath = pathname;
      return this;
    },
  };
  const request = {
    params: { id: '7', postId: '8' },
    currentUser: { id: 44 },
    body: { feedContext: 'profile' },
    accepts: () => 'json',
  };

  await feedController.toggleLike(request, jsonResponse, (error) => { throw error; });
  assert.deepEqual(jsonBody, { success: true, liked: true, likeCount: 2 });
  assert.equal(cacheControl, 'no-store');
  assert.equal(redirectPath, undefined);

  await feedController.toggleLike({
    ...request,
    accepts: () => 'html',
  }, jsonResponse, (error) => { throw error; });
  assert.equal(redirectPath, '/student/organizations/7#posts');
});

test('delete endpoint confirms JSON requests and retains its normal form redirect', async (t) => {
  t.mock.method(feedService, 'deleteOrganizationPost', async () => ({ imagePath: null }));
  let jsonBody;
  let redirectPath;
  const response = {
    set() { return this; },
    json(payload) {
      jsonBody = payload;
      return this;
    },
    redirect(pathname) {
      redirectPath = pathname;
      return this;
    },
  };
  const request = {
    params: { organizationId: '7', postId: '8' },
    currentUser: { id: 44 },
    body: { feedContext: 'profile' },
    accepts: () => 'json',
  };

  await feedController.deletePost(request, response, (error) => { throw error; });
  assert.deepEqual(jsonBody, { success: true, postId: 8 });
  assert.equal(redirectPath, undefined);

  await feedController.deletePost({
    ...request,
    session: {},
    accepts: () => 'html',
  }, response, (error) => { throw error; });
  assert.equal(redirectPath, '/student/organizations/7#posts');
});

test('guests and non-students cannot react to posts', async (t) => {
  const connection = makeConnection(async (sql) => (
    sql.includes("r.name = 'student'") ? [[], []] : [[], []]
  ));
  t.mock.method(pool, 'getConnection', async () => connection);
  await assert.rejects(
    feedService.toggleOrganizationPostLike({
      organizationId: 7,
      postId: 8,
      actorId: 55,
    }),
    { status: 403 }
  );
});

test('post images use shared secure image validation and enforce the upload size cap', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-feed-image-'));
  const filePath = path.join(directory, 'post.png');
  const image = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(image);
  image.write('IHDR', 12, 'ascii');
  image.writeUInt32BE(64, 16);
  image.writeUInt32BE(64, 20);
  await fs.writeFile(filePath, image);

  try {
    const validated = await validateOrganizationImage({
      path: filePath,
      originalname: 'post.png',
      mimetype: 'image/png',
      size: image.length,
    });
    assert.equal(validated.extension, '.png');
    await assert.rejects(
      validateOrganizationImage({
        path: filePath,
        originalname: 'post.png',
        mimetype: 'image/jpeg',
        size: image.length,
      }),
      /Choose a JPG, PNG, or WebP/
    );
    await assert.rejects(
      validateOrganizationImage({
        path: filePath,
        originalname: 'post.png',
        mimetype: 'image/png',
        size: MAX_ORGANIZATION_IMAGE_BYTES + 1,
      }),
      /5 MB or smaller/
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('Posts is the default public tab and shows organization identity, likes and pagination only', async () => {
  const organization = {
    id: 7,
    name: 'Research Society',
    logo_path: '/uploads/organizations/logo.png',
    description: 'Public description',
    membership_applications_open: 1,
    join_eligibility: 'all_students',
    join_department_id: null,
    user_membership_status: 'active',
    active_members_count: 4,
    upcomingEvents: [],
  };
  const posts = [
    {
      id: 8,
      academic_year_id: 2026,
      content: '<script>private?</script>\nVisible update',
      image_path: '/uploads/organizations/photo.png',
      created_at: new Date('2026-03-01T04:00:00Z'),
      like_count: 2,
      liked_by_current_user: true,
      author_user_id: 900,
      author_name: 'Private Officer Name',
      author_position: 'President',
    },
    {
      id: 7,
      academic_year_id: 2025,
      content: 'Historical update',
      image_path: null,
      created_at: new Date('2025-03-01T04:00:00Z'),
      like_count: 0,
      liked_by_current_user: false,
    },
  ];
  const locals = {
    pageTitle: 'Research Society',
    csrfToken: 'test-token',
    documentCategories: [],
    documents: [],
    academicYears: [{ id: 2026, name: '2026-2027' }],
    selectedAcademicYear: { id: 2026, name: '2026-2027' },
    members: [],
    organization,
    organizationEvents: [],
    organizationEventsPage: 1,
    organizationEventsTotalPages: 1,
    organizationPosts: posts,
    organizationPostsPage: 1,
    organizationPostsTotalPages: 2,
    canManagePosts: true,
    canLikePosts: true,
    organizationCurrentAcademicYearId: 2026,
    currentUser: { id: 44, accountStatus: 'active', roles: ['student'] },
    canAccessOrganizationWorkspace: true,
  };
  const file = path.join(root, 'views', 'student', 'organization-detail.ejs');
  const html = await ejs.renderFile(file, locals);

  assert.match(html, /Posts[\s\S]*About Organization[\s\S]*Events[\s\S]*Officers[\s\S]*Organization Documents/);
  assert.match(html, /id="organization-profile-tab-posts"[^>]*aria-selected="true"/);
  assert.match(html, /id="organization-profile-panel-posts"[^>]*data-organization-profile-panel="posts"/);
  assert.doesNotMatch(html, /id="organization-profile-panel-posts"[^>]*hidden/);
  assert.match(html, /Research Society/);
  assert.doesNotMatch(html, /Sign in to like/);
  assert.match(html, /class="organization-feed__like-button is-liked"[^>]*aria-pressed="true"[^>]*>[\s\S]*data-post-like-label>Liked<\/span>[\s\S]*data-post-like-count>2/);
  assert.match(html, /aria-pressed="false"[^>]*>[\s\S]*data-post-like-label>Like<\/span>[\s\S]*organization-feed__like-count" aria-live="polite" data-post-like-count>0/);
  assert.match(html, /2 likes/);
  assert.match(html, /Page 1 of 2/);
  assert.match(html, /postsPage=2&amp;academicYearId=2026#posts/);
  assert.doesNotMatch(html, /Private Officer Name|author_user_id|author_position/);
  assert.match(html, /&lt;script&gt;private\?&lt;\/script&gt;/);
  assert.match(html, /<h3 class="organization-feed__composer-title">Share an update<\/h3>/);
  assert.match(html, /action="\/organizations\/7\/posts" method="POST"/);
  assert.match(html, /name="feedContext" value="profile"/);
  assert.match(html, /data-post-image-input/);
  assert.match(html, /organization-feed__file-meta[\s\S]*&bull;[\s\S]*JPG, PNG, or WebP up to 5 MB/);
  assert.match(html, /data-lucide="camera"/);
  assert.match(html, /data-post-menu-trigger/);
  assert.match(html, /data-post-edit-action/);
  assert.match(html, /data-post-edit-modal/);
  assert.match(html, /data-post-delete-modal/);
  assert.match(html, /data-post-delete-form/);
  assert.match(html, /Are you sure you want to delete this post\?/);
  assert.match(html, /This action cannot be undone\./);
  assert.match(html, /data-post-edit-preview-image/);
  assert.match(html, /data-post-edit-content/);
  assert.match(html, /data-lucide="more-horizontal"/);
  assert.match(html, /data-lucide="pencil"/);
  assert.match(html, /data-lucide="trash-2"/);
  assert.match(html, /data-lucide="heart"/);
  assert.match(html, /data-post-like-form/);
  assert.match(html, /data-post-like-error hidden/);
  assert.doesNotMatch(html, /<details class="organization-feed__manage"|<summary>Edit post<\/summary>/);
  assert.match(html, /data-post-delete-url="\/organizations\/7\/posts\/8\/delete"/);
  assert.doesNotMatch(html, /data-post-delete-url="\/organizations\/7\/posts\/7\/delete"/);
  assert.match(html, /Photo shared by Research Society/);

  const guestHtml = await ejs.renderFile(file, {
    ...locals,
    currentUser: null,
    canLikePosts: false,
    canManagePosts: false,
  });
  assert.match(guestHtml, /Visible update/);
  assert.match(guestHtml, /Sign in to like/);
  assert.match(guestHtml, /organization-feed__like-count-pill[^>]*aria-label="2 likes"/);
  assert.doesNotMatch(guestHtml, /action="\/student\/organizations\/7\/posts\/8\/like"/);
  assert.doesNotMatch(guestHtml, /data-post-menu-trigger/);
  assert.doesNotMatch(guestHtml, /data-post-edit-modal|data-post-delete-modal/);
  assert.doesNotMatch(guestHtml, /Share an update|Edit post|Delete post/);
  assert.doesNotMatch(guestHtml, /action="\/organizations\/7\/posts"/);
});

test('workspace and public profile share post presentation and authorized management controls', async () => {
  const organization = {
    id: 7,
    name: 'Research Society',
    logo_path: '/uploads/organizations/logo.png',
  };
  const locals = {
    organization,
    csrfToken: 'test-token',
    currentUser: { id: 44, accountStatus: 'active', roles: ['student'] },
    organizationPosts: [{
      id: 8,
      academic_year_id: 2026,
      content: 'Shared workspace update',
      image_path: null,
      created_at: new Date('2026-03-01T04:00:00Z'),
      like_count: 2,
      liked_by_current_user: true,
    }],
    organizationPostsPage: 1,
    organizationPostsTotalPages: 1,
    organizationCurrentAcademicYearId: 2026,
    canManagePosts: true,
    canManageHistoricalPosts: false,
    canLikePosts: true,
    isSystemAdmin: false,
    academicYears: [],
    pageTitle: 'Posts | Research Society',
    pageScripts: ['/js/public-organization-profile.js'],
    extraStyles: [],
  };
  const publicHtml = await ejs.renderFile(
    path.join(root, 'views', 'student', 'organization-detail.ejs'),
    {
      ...locals,
      pageTitle: 'Research Society',
      organizationEvents: [],
      organizationEventsPage: 1,
      organizationEventsTotalPages: 1,
      canAccessOrganizationWorkspace: true,
      academicYears: [],
      selectedAcademicYear: null,
      members: [],
      documents: [],
      documentCategories: [],
      isFollowingOrganization: false,
    }
  );
  const workspaceHtml = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'posts.ejs'),
    locals
  );
  const postMarkup = (html) => html
    .match(/<article class="organization-feed__post"[^>]*>[\s\S]*?<\/article>/)?.[0]
    .replace(/feedContext" value="(?:profile|workspace)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const modalMarkup = (html) => html
    .match(/<dialog class="organization-feed__modal"[\s\S]*?<\/dialog>[\s\S]*?<dialog class="organization-feed__modal organization-feed__delete-modal"[\s\S]*?<\/dialog>/)?.[0]
    .replace(/feedContext" value="(?:profile|workspace)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  assert.equal(postMarkup(workspaceHtml), postMarkup(publicHtml));
  assert.equal(modalMarkup(workspaceHtml), modalMarkup(publicHtml));
  assert.doesNotMatch(workspaceHtml, /class="organization-feed__heading"|organization-feed-heading|organization-workspace-feed-heading/);
  assert.doesNotMatch(publicHtml, /class="organization-feed__heading"|organization-feed-heading|organization-workspace-feed-heading/);
  assert.match(workspaceHtml, /<h3 class="organization-feed__composer-title">Share an update<\/h3>/);
  assert.match(workspaceHtml, /data-post-autoresize/);
  assert.match(workspaceHtml, /data-post-image-input/);
  assert.match(workspaceHtml, /data-post-image-name/);
  assert.match(workspaceHtml, /data-post-image-remove hidden/);
  assert.match(workspaceHtml, /data-lucide="camera"/);
  assert.match(workspaceHtml, /organization-feed__file-meta[\s\S]*data-post-image-name[\s\S]*&bull;[\s\S]*JPG, PNG, or WebP up to 5 MB/);
  assert.match(workspaceHtml, /href="\/student\/organizations\/7#posts">View public feed/);
  assert.match(workspaceHtml, /action="\/organizations\/7\/posts" method="POST"/);
  assert.match(workspaceHtml, /data-post-edit-url="\/organizations\/7\/posts\/8\/update"/);
  assert.match(workspaceHtml, /data-post-delete-url="\/organizations\/7\/posts\/8\/delete"/);
  assert.match(workspaceHtml, /data-post-edit-modal/);
  assert.match(workspaceHtml, /data-post-delete-modal/);
  assert.match(publicHtml, /data-post-edit-modal/);
  assert.match(publicHtml, /data-post-delete-modal/);
  assert.match(workspaceHtml, /name="feedContext" value="workspace"/);
});

test('both interfaces render the same empty state and gate the public composer by authorization', async () => {
  const organization = { id: 7, name: 'Research Society', logo_path: null };
  const baseLocals = {
    organization,
    csrfToken: 'test-token',
    currentUser: { id: 44, accountStatus: 'active', roles: ['student'] },
    organizationPosts: [],
    organizationPostsPage: 1,
    organizationPostsTotalPages: 1,
    organizationCurrentAcademicYearId: 2026,
    canManagePosts: true,
    canManageHistoricalPosts: false,
    canLikePosts: true,
    isSystemAdmin: false,
    academicYears: [],
    pageTitle: 'Posts | Research Society',
    extraStyles: [],
  };
  const workspaceHtml = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'posts.ejs'),
    baseLocals
  );
  const profileHtml = await ejs.renderFile(
    path.join(root, 'views', 'student', 'organization-detail.ejs'),
    {
      ...baseLocals,
      pageTitle: 'Research Society',
      organizationEvents: [],
      organizationEventsPage: 1,
      organizationEventsTotalPages: 1,
      canAccessOrganizationWorkspace: true,
      selectedAcademicYear: null,
      members: [],
      documents: [],
      documentCategories: [],
      isFollowingOrganization: false,
    }
  );

  for (const html of [workspaceHtml, profileHtml]) {
    assert.match(html, /No posts yet/);
    assert.match(html, /Share announcements, updates, and highlights with your organization\./);
    assert.match(html, /organization-feed__empty-icon[\s\S]*data-lucide="megaphone"/);
  }
  assert.match(profileHtml, /<h3 class="organization-feed__composer-title">Share an update<\/h3>/);
  assert.match(workspaceHtml, /<h3 class="organization-feed__composer-title">Share an update<\/h3>/);

  const visitorHtml = await ejs.renderFile(
    path.join(root, 'views', 'student', 'organization-detail.ejs'),
    {
      ...baseLocals,
      pageTitle: 'Research Society',
      currentUser: null,
      canManagePosts: false,
      canLikePosts: false,
      organizationEvents: [],
      organizationEventsPage: 1,
      organizationEventsTotalPages: 1,
      canAccessOrganizationWorkspace: false,
      selectedAcademicYear: null,
      members: [],
      documents: [],
      documentCategories: [],
      isFollowingOrganization: false,
    }
  );
  assert.doesNotMatch(visitorHtml, /Share an update|data-post-menu-trigger|data-post-edit-modal|data-post-delete-modal|Delete post/);
});

test('post composer expands text and selected image can be removed', () => {
  const listeners = new Map();
  const textarea = {
    style: {},
    scrollHeight: 116,
    closest: () => null,
    addEventListener: (eventName, listener) => listeners.set(`textarea:${eventName}`, listener),
  };
  const fileName = { textContent: '' };
  const removeButton = {
    hidden: true,
    addEventListener: (eventName, listener) => listeners.set(`remove:${eventName}`, listener),
  };
  const form = {
    querySelector(selector) {
      if (selector === '[data-post-image-name]') return fileName;
      if (selector === '[data-post-image-remove]') return removeButton;
      return null;
    },
  };
  let selectedFiles = [];
  const input = {
    value: '',
    get files() {
      return this.value ? selectedFiles : [];
    },
    closest: () => form,
    addEventListener: (eventName, listener) => listeners.set(`input:${eventName}`, listener),
  };
  const document = {
    readyState: 'complete',
    querySelector: () => null,
    addEventListener: () => {},
    querySelectorAll(selector) {
      if (selector === '[data-post-autoresize]') return [textarea];
      if (selector === '[data-post-image-input]') return [input];
      return [];
    },
  };
  const script = require('node:fs').readFileSync(
    path.join(root, 'public', 'js', 'public-organization-profile.js'),
    'utf8'
  );

  vm.runInNewContext(script, { document, window: { confirm: () => true } });
  assert.equal(textarea.style.height, '116px');
  assert.equal(fileName.textContent, 'No photo selected');
  assert.equal(removeButton.hidden, true);
  input.value = 'C:\\fakepath\\announcement.png';
  selectedFiles = [{ name: 'announcement.png' }];
  listeners.get('input:change')();
  assert.equal(fileName.textContent, 'announcement.png');
  assert.equal(removeButton.hidden, false);
  listeners.get('remove:click')();
  assert.equal(input.value, '');
  assert.equal(fileName.textContent, 'No photo selected');
  assert.equal(removeButton.hidden, true);
});

test('post management modals cancel, save, delete, and keep server errors in the modal', async () => {
  let activeElement = null;
  const makeElement = (properties = {}) => {
    const listeners = new Map();
    const attributes = new Map();
    const element = {
      listeners,
      attributes,
      dataset: {},
      classList: { toggle() {} },
      addEventListener(name, listener) {
        const handlers = listeners.get(name) || [];
        handlers.push(listener);
        listeners.set(name, handlers);
      },
      dispatch(name, event = {}) {
        return (listeners.get(name) || []).map((listener) => listener(event));
      },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      getAttribute(name) { return attributes.get(name) || null; },
      removeAttribute(name) { attributes.delete(name); },
      focus() { activeElement = this; },
      append() {},
      isConnected: true,
    };
    return Object.assign(element, properties);
  };

  const textarea = makeElement({ style: {}, scrollHeight: 72, value: '' });
  const postContent = makeElement({ textContent: 'Original post content' });
  const postImage = makeElement({ src: '/uploads/original.webp' });
  const postFooter = makeElement({});
  const publisher = makeElement({ textContent: 'Research Society' });
  const postList = makeElement({
    querySelector(selector) {
      return selector === '.organization-feed__post' && post.isConnected ? post : null;
    },
    replaceWith(emptyState) { this.emptyState = emptyState; },
  });
  const feedPanel = makeElement({});
  const post = makeElement({
    dataset: { postId: '8' },
    nextElementSibling: null,
    querySelector(selector) {
      if (selector === '.organization-feed__content') return postContent;
      if (selector === '.organization-feed__image') return postImage;
      if (selector === '.organization-feed__post-footer') return postFooter;
      if (selector === '.organization-feed__publisher strong') return publisher;
      return null;
    },
    closest(selector) {
      if (selector === '.organization-feed__list') return postList;
      return null;
    },
    remove() { this.isConnected = false; },
  });
  const trigger = makeElement({});
  const editAction = makeElement({ dataset: { postEditUrl: '/organizations/7/posts/8/update' } });
  const deleteAction = makeElement({ dataset: { postDeleteUrl: '/organizations/7/posts/8/delete' } });
  const panel = makeElement({
    hidden: true,
    querySelector(selector) { return selector === '[role="menuitem"]' ? editAction : null; },
    querySelectorAll(selector) { return selector === '[role="menuitem"]' ? [editAction, deleteAction] : []; },
  });
  const menu = makeElement({
    contains(target) { return target === trigger || target === editAction || target === deleteAction; },
    closest(selector) { return selector === '.organization-feed__post' ? post : null; },
    querySelector(selector) {
      if (selector === '[data-post-menu-trigger]') return trigger;
      if (selector === '[data-post-menu-panel]') return panel;
      if (selector === '[data-post-edit-action]') return editAction;
      if (selector === '[data-post-delete-action]') return deleteAction;
      return null;
    },
  });

  const currentImagePreview = makeElement({});
  const preview = makeElement({ hidden: true });
  const removeImageLabel = makeElement({ hidden: true });
  const fileName = makeElement({ textContent: 'No photo selected' });
  const removeSelectedImage = makeElement({ hidden: true });
  const editError = makeElement({ hidden: true, textContent: '' });
  const editSubmit = makeElement({ disabled: false });
  const editCancel = makeElement({});
  const editForm = makeElement({
    action: '',
    reset() { this.resetCount = (this.resetCount || 0) + 1; },
    querySelector(selector) {
      const values = {
        '[data-post-edit-content]': textarea,
        '[data-post-edit-error]': editError,
        '[data-post-edit-submit]': editSubmit,
        '[data-post-edit-preview]': preview,
        '[data-post-edit-preview-image]': currentImagePreview,
        '[data-post-remove-current-image-label]': removeImageLabel,
        '[data-post-image-name]': fileName,
        '[data-post-image-remove]': removeSelectedImage,
      };
      return values[selector] || null;
    },
  });
  const deleteError = makeElement({ hidden: true, textContent: '' });
  const deleteSubmit = makeElement({ disabled: false });
  const deleteCancel = makeElement({});
  const deleteForm = makeElement({
    action: '',
    reset() { this.resetCount = (this.resetCount || 0) + 1; },
    querySelector(selector) {
      if (selector === '[data-post-delete-error]') return deleteError;
      if (selector === '[data-post-delete-submit]') return deleteSubmit;
      if (selector === '[data-post-modal-cancel]') return deleteCancel;
      return null;
    },
  });
  const editDialog = makeElement({
    open: false,
    showModal() { this.open = true; },
    close() {
      this.open = false;
      this.dispatch('close');
    },
    querySelector(selector) {
      if (selector === '[data-post-edit-form]' || selector === 'form') return editForm;
      if (selector === '[role="alert"]') return editError;
      return null;
    },
    querySelectorAll(selector) {
      return selector === '[data-post-modal-cancel]' ? [editCancel] : [];
    },
  });
  const deleteDialog = makeElement({
    open: false,
    showModal() { this.open = true; },
    close() {
      this.open = false;
      this.dispatch('close');
    },
    querySelector(selector) {
      if (selector === '[data-post-delete-form]' || selector === 'form') return deleteForm;
      if (selector === '[role="alert"]') return deleteError;
      if (selector === '.organization-feed') return feedPanel;
      return null;
    },
    querySelectorAll(selector) {
      return selector === '[data-post-modal-cancel]' ? [deleteCancel] : [];
    },
    closest(selector) { return selector === '.organization-feed' ? feedPanel : null; },
  });
  const documentListeners = new Map();
  const document = {
    readyState: 'complete',
    get activeElement() { return activeElement; },
    addEventListener: (name, listener) => documentListeners.set(name, listener),
    querySelector(selector) {
      if (selector === '[data-post-edit-modal]') return editDialog;
      if (selector === '[data-post-delete-modal]') return deleteDialog;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-post-menu]') return [menu];
      if (selector === '[data-post-autoresize]') return [textarea];
      return [];
    },
    createElement() {
      return makeElement({
        append() {},
      });
    },
  };
  const responses = [];
  let requestCount = 0;
  const location = { href: 'http://localhost:3000/student/organizations/7#posts' };
  const window = {
    location,
    OrbitLucideIcons: { initialize() {} },
    fetch: async () => {
      requestCount += 1;
      return responses.shift();
    },
  };
  class TestFormData {
    constructor(form) { this.form = form; }
    [Symbol.iterator]() {
      return [['_csrf', 'test-token']][Symbol.iterator]();
    }
  }
  const script = require('node:fs').readFileSync(
    path.join(root, 'public', 'js', 'public-organization-profile.js'),
    'utf8'
  );
  vm.runInNewContext(script, { document, window, FormData: TestFormData, URLSearchParams });

  const openMenu = async () => {
    await trigger.dispatch('click');
    assert.equal(panel.hidden, false);
  };
  const submitForm = async (form) => {
    let prevented = false;
    await Promise.all(form.dispatch('submit', { preventDefault() { prevented = true; } }));
    assert.equal(prevented, true);
  };

  await openMenu();
  await editAction.dispatch('click');
  assert.equal(editDialog.open, true);
  assert.equal(editForm.action, '/organizations/7/posts/8/update');
  assert.equal(textarea.value, 'Original post content');
  assert.equal(preview.hidden, false);
  assert.equal(currentImagePreview.src, postImage.src);
  assert.equal(activeElement, textarea);
  textarea.value = '  ';
  await submitForm(editForm);
  assert.equal(editDialog.open, true);
  assert.equal(editError.textContent, 'Post text cannot be empty.');
  assert.equal(requestCount, 0);
  await editCancel.dispatch('click');
  assert.equal(editDialog.open, false);
  assert.equal(editForm.resetCount, 2);
  assert.equal(activeElement, trigger);

  await openMenu();
  await editAction.dispatch('click');
  textarea.value = 'Updated content';
  let resolveSaveResponse;
  responses.push(new Promise((resolve) => { resolveSaveResponse = resolve; }));
  const saving = submitForm(editForm);
  await Promise.resolve();
  assert.equal(editSubmit.disabled, true);
  await submitForm(editForm);
  assert.equal(requestCount, 1);
  resolveSaveResponse({
    ok: true,
    async json() {
      return { success: true, content: 'Updated content', imagePath: '/uploads/replacement.webp' };
    },
  });
  await saving;
  assert.equal(editDialog.open, false);
  assert.equal(postContent.textContent, 'Updated content');
  assert.equal(postImage.src, '/uploads/replacement.webp');

  await openMenu();
  await editAction.dispatch('click');
  textarea.value = 'Should remain unchanged';
  responses.push({
    ok: false,
    async json() { return { success: false, message: 'Save failed.' }; },
  });
  await submitForm(editForm);
  assert.equal(editDialog.open, true);
  assert.equal(editError.textContent, 'Save failed.');
  assert.equal(postContent.textContent, 'Updated content');
  await editCancel.dispatch('click');

  await openMenu();
  await deleteAction.dispatch('click');
  assert.equal(deleteDialog.open, true);
  assert.equal(deleteForm.action, '/organizations/7/posts/8/delete');
  await deleteCancel.dispatch('click');
  assert.equal(deleteDialog.open, false);

  await openMenu();
  await deleteAction.dispatch('click');
  responses.push({
    ok: false,
    async json() { return { success: false, message: 'Delete failed.' }; },
  });
  await submitForm(deleteForm);
  assert.equal(deleteDialog.open, true);
  assert.equal(deleteError.textContent, 'Delete failed.');
  assert.equal(post.isConnected, true);

  responses.push({
    ok: true,
    async json() { return { success: true, postId: 8 }; },
  });
  await submitForm(deleteForm);
  assert.equal(deleteDialog.open, false);
  assert.equal(post.isConnected, false);
  assert.ok(postList.emptyState);
  assert.equal(location.href, 'http://localhost:3000/student/organizations/7#posts');
  assert.doesNotMatch(script, /window\.(?:confirm|alert)\(/);
});

test('Like form uses fetch, blocks duplicate requests, and restores state on failure', async () => {
  const formListeners = [];
  const attributes = new Map([
    ['aria-pressed', 'false'],
    ['aria-label', 'Like post; 1 like'],
  ]);
  const classes = new Set();
  const button = {
    disabled: false,
    classList: {
      toggle(name, force) {
        if (force) classes.add(name);
        else classes.delete(name);
      },
      contains: (name) => classes.has(name),
    },
    addEventListener: () => {},
    getAttribute: (name) => attributes.get(name) || null,
    setAttribute: (name, value) => attributes.set(name, String(value)),
    removeAttribute: (name) => attributes.delete(name),
    querySelector(selector) {
      if (selector === '[data-post-like-label]') return label;
      if (selector === '[data-post-like-count]') return count;
      return null;
    },
  };
  const label = { textContent: 'Like' };
  const count = { textContent: '1' };
  const errorMessage = { hidden: true, textContent: '' };
  const form = {
    action: '/student/organizations/7/posts/8/like',
    dataset: {},
    addEventListener: (name, listener) => {
      if (name === 'submit') formListeners.push(listener);
    },
    querySelector(selector) {
      if (selector === 'button[type="submit"]') return button;
      if (selector === '[data-post-like-error]') return errorMessage;
      return null;
    },
  };
  const document = {
    readyState: 'complete',
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === '[data-post-like-form]') return [form];
      return [];
    },
  };
  let fetchCalls = 0;
  let resolveFirstRequest;
  const location = { href: 'http://localhost:3000/student/organizations/7#posts' };
  const window = {
    location,
    fetch(url, options) {
      fetchCalls += 1;
      assert.equal(url, form.action);
      assert.equal(options.method, 'POST');
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.headers.Accept, 'application/json');
      assert.match(options.body.toString(), /_csrf=test-token/);
      return new Promise((resolve) => { resolveFirstRequest = resolve; });
    },
  };
  class TestFormData {
    constructor() {
      this.entries = [['_csrf', 'test-token'], ['feedContext', 'profile']];
    }

    [Symbol.iterator]() {
      return this.entries[Symbol.iterator]();
    }
  }
  const script = require('node:fs').readFileSync(
    path.join(root, 'public', 'js', 'public-organization-profile.js'),
    'utf8'
  );
  vm.runInNewContext(script, {
    document,
    window,
    FormData: TestFormData,
    URLSearchParams,
  });

  const submit = async () => {
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    await Promise.all(formListeners.map((listener) => listener(event)));
    assert.equal(prevented, true);
  };
  const firstRequest = submit();
  await Promise.resolve();
  assert.equal(button.disabled, true);
  await submit();
  assert.equal(fetchCalls, 1);
  resolveFirstRequest({
    ok: true,
    async json() {
      return { success: true, liked: true, likeCount: 2 };
    },
  });
  await firstRequest;
  assert.equal(attributes.get('aria-pressed'), 'true');
  assert.equal(attributes.get('aria-label'), 'Unlike post; 2 likes');
  assert.equal(label.textContent, 'Liked');
  assert.equal(count.textContent, '2');
  assert.equal(classes.has('is-liked'), true);

  window.fetch = async () => ({
    ok: true,
    async json() {
      return { success: true, liked: false, likeCount: 1 };
    },
  });
  await submit();
  assert.equal(attributes.get('aria-pressed'), 'false');
  assert.equal(label.textContent, 'Like');
  assert.equal(count.textContent, '1');
  assert.equal(classes.has('is-liked'), false);

  window.fetch = async () => ({
    ok: false,
    async json() {
      return { success: false, message: 'Invalid or expired security token.' };
    },
  });
  await submit();
  assert.equal(attributes.get('aria-pressed'), 'false');
  assert.equal(label.textContent, 'Like');
  assert.equal(count.textContent, '1');
  assert.equal(errorMessage.hidden, false);
  assert.equal(errorMessage.textContent, 'Invalid or expired security token.');
  assert.equal(location.href, 'http://localhost:3000/student/organizations/7#posts');
});

test('feed styles constrain width, provide quiet white cards, and wrap the mobile toolbar', () => {
  const styles = require('node:fs').readFileSync(
    path.join(root, 'public', 'css', 'organization.css'),
    'utf8'
  );
  assert.match(styles, /\.organization-feed\s*\{[^}]*max-width:\s*48rem;[^}]*margin-inline:\s*auto;/);
  assert.match(styles, /\.organization-feed__composer\s*\{[^}]*border-radius:\s*18px;[^}]*background:\s*#ffffff;/);
  assert.match(styles, /\.organization-feed__post\s*\{[^}]*border-radius:\s*18px;[^}]*background:\s*#ffffff;/);
  assert.match(styles, /\.organization-feed__file-input\s*\{[^}]*clip-path:\s*inset\(50%\);/);
  assert.match(styles, /\.organization-feed__file-meta\s*\{[^}]*gap:\s*8px;/);
  assert.match(styles, /\.organization-feed__file-separator\s*\{/);
  assert.match(styles, /\.organization-feed textarea\s*\{[^}]*resize:\s*none;/);
  assert.match(styles, /\.organization-feed__composer-actions\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(styles, /\.organization-feed__post-footer\s*\{[^}]*padding-top:\s*14px;[^}]*border-top:/);
  assert.match(styles, /html\[data-theme="dark"\] \.organization-feed__post-footer\s*\{[^}]*border-top-color:\s*rgba\(255, 255, 255, 0\.06\);/);
  assert.match(styles, /\.organization-feed__publisher-avatar\s*\{[^}]*overflow:\s*hidden;/);
  assert.match(styles, /\.organization-feed__publisher-logo\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*object-fit:\s*cover;/);
  assert.match(styles, /\.organization-feed__post-menu-panel\[hidden\][\s\S]*display:\s*none;/);
  assert.match(styles, /\.organization-feed__modal\s*\{[^}]*max-width:\s*560px;[^}]*border-radius:\s*20px;/);
  assert.match(styles, /\.organization-feed__modal::backdrop\s*\{/);
  assert.match(styles, /\.organization-feed__modal-actions\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.doesNotMatch(styles, /organization-feed__manage/);
  assert.match(styles, /@media \(max-width: 600px\) \{[\s\S]*?\.organization-feed__composer-actions > \.button\s*\{[^}]*width:\s*100%;/);
});

test('feed migration defines immediate posts, soft deletion, scoped years and unique student likes in both schemas', () => {
  const migration = require('node:fs').readFileSync(
    path.join(root, 'database', 'migrations', '063_organization_posts_feed.sql'),
    'utf8'
  );
  assert.match(migration, /CREATE TABLE IF NOT EXISTS `organization_posts`/);
  assert.match(migration, /`academic_year_id` BIGINT NOT NULL/);
  assert.match(migration, /`author_user_id` BIGINT NULL/);
  assert.match(migration, /`deleted_at` TIMESTAMP NULL/);
  assert.match(migration, /PRIMARY KEY \(`post_id`, `user_id`\)/);
  assert.doesNotMatch(migration, /`status`|draft|pending|approval/i);
  assert.match(migration, /VALUES \('063_organization_posts_feed'\)/);
  for (const relativePath of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = require('node:fs').readFileSync(path.join(root, relativePath), 'utf8');
    assert.match(schema, /CREATE TABLE IF NOT EXISTS `organization_posts`/);
    assert.match(schema, /CREATE TABLE IF NOT EXISTS `organization_post_likes`/);
    assert.match(schema, /VALUES \('063_organization_posts_feed'\)/);
  }
});
