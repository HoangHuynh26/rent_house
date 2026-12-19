import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.DATABASE_URL = '';
process.env.DISABLE_EXTERNAL_BACKUP = 'true';
process.env.NODE_ENV = 'test';

const { memoryStore } = await import('../src/config/db.js');
const seoService = await import('../src/services/seo.service.js');
const { handler: apiHandler } = await import('../netlify/functions/api.mjs');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../frontend/public');

const ensureSeoTestAdmin = () => {
  const adminId = 'test-admin-seo-id';
  if (!memoryStore.admins.some((a) => a.id === adminId)) {
    memoryStore.admins.push({
      id: adminId,
      username: 'admin_seo_test',
      full_name: 'Admin Test SEO',
      phone: '0900000001',
      role: 'super_admin',
      status: 'active',
    });
  }
  return adminId;
};

test('Public branding logos, favicons, and Google Search Console verification file are valid', async () => {
  const gscText = (await fs.readFile(path.join(publicDir, 'googlece2476463a9f3baa.html'), 'utf8')).trim();
  assert.strictEqual(gscText, 'google-site-verification: googlece2476463a9f3baa.html');

  const pngFiles = ['logo.png', 'favicon-16x16.png', 'favicon-32x32.png', 'favicon-48x48.png', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
  for (const fname of pngFiles) {
    const buf = await fs.readFile(path.join(publicDir, fname));
    assert.strictEqual(
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47,
      true,
      `${fname} must be a valid PNG image`
    );
  }

  const icoBuf = await fs.readFile(path.join(publicDir, 'favicon.ico'));
  assert.strictEqual(icoBuf[0] === 0 && icoBuf[1] === 0 && icoBuf[2] === 1 && icoBuf[3] === 0, true);

  const logoSvg = await fs.readFile(path.join(publicDir, 'logo.svg'), 'utf8');
  assert.ok(logoSvg.includes('<svg') && logoSvg.includes('Left T') && logoSvg.includes('Right T'), 'logo.svg must contain TT monogram');

  const sitemapXml = await fs.readFile(path.join(publicDir, 'sitemap.xml'), 'utf8');
  assert.ok(sitemapXml.includes('<urlset'));
  assert.ok(!sitemapXml.includes('#rooms'), 'sitemap.xml must not use fragment URLs ignored by Google');

  const robotsTxt = await fs.readFile(path.join(publicDir, 'robots.txt'), 'utf8');
  assert.ok(robotsTxt.includes('googlece2476463a9f3baa.html'));
  assert.ok(robotsTxt.includes('Sitemap: https://nhatrothanhtam.netlify.app/sitemap.xml'));
});

test('Saved legacy SEO uses the current name and address while retaining custom settings', async () => {
  const legacyRow = {
    action: 'SEO_SETTINGS',
    new_data: {
      siteTitle: 'Nhà Trọ Thanh Tâm - Cho Thuê Phòng Trọ',
      siteDescription: 'Hệ thống phòng trọ Nhà Trọ Thanh Tâm: Cho thuê phòng trọ cao cấp, gác lửng, máy lạnh, camera an ninh 24/7, tra cứu chỉ số điện nước minh bạch bằng hình ảnh công tơ thực tế.',
      siteKeywords: 'nhà trọ thanh tâm, thuê phòng trọ, phòng trọ giá rẻ, phòng trọ tân triệu, phòng trọ đồng nai, phòng trọ có gác lửng, phòng trọ máy lạnh, tra cứu tiền trọ',
      businessAddress: 'Trục 16, Phường Tân Triệu',
      businessLocality: 'Đồng Nai',
      canonicalBaseUrl: 'https://nhatrothanhtam.netlify.app',
      ogImageUrl: 'https://nhatrothanhtam.netlify.app/og-image.png',
      gscMetaToken: 'retained-gsc-token',
    },
  };
  memoryStore.audit_logs.unshift(legacyRow);
  try {
    const { settings, jsonLd } = await seoService.getPublicSeoPayload();
    assert.strictEqual(settings.siteTitle, 'Nhà Trọ Thanh Tâm – Phường Tân Triều, Thành phố Đồng Nai');
    assert.strictEqual(settings.siteDescription, 'Nhà Trọ Thanh Tâm tại phường Tân Triều, thành phố Đồng Nai.');
    assert.strictEqual(settings.siteKeywords, 'nhà trọ thanh tâm, phường tân triều, thành phố đồng nai');
    assert.strictEqual(settings.ogImageUrl, 'https://nhatrothanhtam.netlify.app/logo.png');
    assert.strictEqual(settings.gscMetaToken, 'retained-gsc-token');

    const business = jsonLd['@graph'][1];
    assert.strictEqual(business.address.streetAddress, 'Trục 16, Phường Tân Triều');
    assert.strictEqual(business.address.addressLocality, 'Thành phố Đồng Nai');
    assert.strictEqual(business.description, settings.siteDescription);
    for (const property of ['telephone', 'priceRange', 'currenciesAccepted', 'paymentAccepted', 'amenityFeature']) {
      assert.ok(!(property in business));
    }

    const sitemap = await seoService.generateDynamicSitemapXml(settings);
    assert.ok(sitemap.includes(`<image:caption>${settings.siteDescription}</image:caption>`));
    assert.strictEqual(sitemap.match(/<image:image>/g)?.length, 1);

    legacyRow.new_data.ogImageUrl = 'https://cdn.example.com/custom-sharing-image.png';
    legacyRow.new_data.siteTitle = 'Nhà Trọ Thanh Tâm tại Đồng Nai';
    const customized = await seoService.getSeoSettings();
    assert.strictEqual(customized.ogImageUrl, 'https://cdn.example.com/custom-sharing-image.png');
    assert.strictEqual(customized.siteTitle, 'Nhà Trọ Thanh Tâm tại Đồng Nai');
  } finally {
    memoryStore.audit_logs.shift();
  }
});

test('SEO Service health check scores 100% and persists custom GSC meta token cleanly', async () => {
  const defaults = await seoService.getSeoSettings();
  const report = await seoService.getSeoHealthReport(defaults);

  assert.strictEqual(report.score, 100);
  assert.strictEqual(report.passedCount, report.totalChecks);

  const saved = await seoService.saveSeoSettings({
    siteTitle: 'Nhà Trọ Thanh Tâm - Phòng Trọ Đẹp Tân Triệu',
    siteDescription: 'Cho thuê phòng trọ tiện nghi tại Phường Tân Triệu, Đồng Nai với công tơ điện nước minh bạch.',
    gscMetaToken: '<meta name="google-site-verification" content="abcXYZ_token_123" />',
  });

  assert.strictEqual(saved.gscMetaToken, 'abcXYZ_token_123');
  const reloaded = await seoService.getSeoSettings();
  assert.strictEqual(reloaded.siteTitle, 'Nhà Trọ Thanh Tâm - Phòng Trọ Đẹp Tân Triệu');
  assert.strictEqual(reloaded.gscMetaToken, 'abcXYZ_token_123');

  const schema = seoService.buildStructuredDataJsonLd(reloaded);
  assert.strictEqual(schema['@graph'][1].logo.url, 'https://nhatrothanhtam.netlify.app/logo.png');
  assert.strictEqual(schema['@graph'][1].address.addressLocality, 'Thành phố Đồng Nai');
});

test('Netlify apiHandler serves public /api/seo endpoints and enforces requireAdmin on /api/seo/admin', async () => {
  const adminId = ensureSeoTestAdmin();

  const publicRes = await apiHandler(
    { httpMethod: 'GET', path: '/.netlify/functions/api/seo/public', headers: {} },
    {}
  );
  assert.strictEqual(publicRes.statusCode, 200);
  const publicJson = JSON.parse(publicRes.body);
  assert.strictEqual(publicJson.success, true);
  assert.ok(publicJson.data.jsonLd['@graph']);

  const sitemapRes = await apiHandler(
    { httpMethod: 'GET', path: '/.netlify/functions/api/seo/sitemap.xml', headers: {} },
    {}
  );
  assert.strictEqual(sitemapRes.statusCode, 200);
  assert.ok(sitemapRes.body.includes('<urlset'));

  const robotsRes = await apiHandler(
    { httpMethod: 'GET', path: '/.netlify/functions/api/seo/robots.txt', headers: {} },
    {}
  );
  assert.strictEqual(robotsRes.statusCode, 200);
  assert.ok(robotsRes.body.includes('Disallow: /admin/'));

  const unauthRes = await apiHandler(
    { httpMethod: 'GET', path: '/.netlify/functions/api/seo/admin', headers: {} },
    {}
  );
  assert.strictEqual(unauthRes.statusCode, 401);

  const authHeaders = { 'x-admin-session': adminId, 'content-type': 'application/json' };
  const adminRes = await apiHandler(
    { httpMethod: 'GET', path: '/.netlify/functions/api/seo/admin', headers: authHeaders },
    {}
  );
  assert.strictEqual(adminRes.statusCode, 200);
  const adminJson = JSON.parse(adminRes.body);
  assert.strictEqual(adminJson.data.healthReport.score, 100);
  assert.strictEqual(adminJson.data.gscInfo.verificationFileName, 'googlece2476463a9f3baa.html');

  const healthRes = await apiHandler(
    { httpMethod: 'GET', path: '/.netlify/functions/api/health', headers: {} },
    {}
  );
  assert.strictEqual(healthRes.statusCode, 200);

  const loginRes = await apiHandler(
    {
      httpMethod: 'POST',
      path: '/.netlify/functions/api/auth/admin/login',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong_password' }),
    },
    {}
  );
  assert.strictEqual(loginRes.statusCode, 401);
});
