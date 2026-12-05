import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateIp, fetchPublic } from '../src/http.js';
import { iconLinks, imageExt, fetchLogos, listLogos } from '../src/logos.js';

test('private and internal addresses are refused', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1'])
    assert.ok(privateIp(ip), ip);
  for (const ip of ['8.8.8.8', '185.143.233.1', '2a01:4f8::1']) assert.ok(!privateIp(ip), ip);
  const toLocal = async () => [{ address: '127.0.0.1' }];
  await assert.rejects(fetchPublic('http://shop.example/x', { lookupFn: toLocal }), /blocked address/);
  await assert.rejects(fetchPublic('http://192.168.1.1/'), /blocked address/);
  await assert.rejects(fetchPublic('file:///etc/passwd'), /blocked scheme/);
  await assert.rejects(fetchPublic('http://shop.example:6379/'), /blocked port/);
});

test('icon discovery prefers big declared icons and falls back to /favicon.ico', () => {
  const html = `<head><link rel="icon" href="/f-32.png" sizes="32x32"><link rel="stylesheet" href="/x.css">
    <link href="https://cdn.x/apple.png" rel="apple-touch-icon" sizes="180x180"><link rel='shortcut icon' href='fav.svg'></head>`;
  assert.deepEqual(iconLinks(html, 'https://snapppay.ir/a/'), [
    'https://cdn.x/apple.png', 'https://snapppay.ir/f-32.png', 'https://snapppay.ir/a/fav.svg', 'https://snapppay.ir/favicon.ico',
  ]);
});

test('image type comes from the bytes, not the headers', () => {
  assert.equal(imageExt(Buffer.from('\x89PNG\r\n\x1a\n....', 'latin1')), 'png');
  assert.equal(imageExt(Buffer.from([0, 0, 1, 0, 1, 0])), 'ico');
  assert.equal(imageExt(Buffer.from('<?xml version="1.0"?><svg xmlns="x"></svg>')), 'svg');
  assert.equal(imageExt(Buffer.from('<!doctype html><html>')), null, 'an HTML error page is not an icon');
});

test('logos are downloaded once, skipping non-images', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logos-'));
  const png = Buffer.from('\x89PNG\r\n\x1a\nDATA', 'latin1');
  const files = {
    'https://a.ir/': '<link rel="icon" href="/bad.png"><link rel="apple-touch-icon" href="/good.png">',
    'https://a.ir/good.png': png,
    'https://a.ir/bad.png': '<html>404</html>',
    'https://b.ir/': '<html>no icons</html>',
    'https://b.ir/favicon.ico': '<html>not found</html>',
    // c's homepage blocks us, but its standard icon path works
    'https://c.ir/favicon.ico': Buffer.from([0, 0, 1, 0, 1, 0]),
  };
  let calls = 0;
  const fake = async (url) => { calls++; if (!(url in files)) throw new Error('404'); return { url, body: Buffer.from(files[url]) }; };
  assert.deepEqual(await fetchLogos(dir, { a: 'https://a.ir/', b: 'https://b.ir/', c: 'https://c.ir/' }, fake), { a: '/logos/a.png', c: '/logos/c.ico' });
  assert.deepEqual(readdirSync(dir).sort(), ['a.png', 'c.ico']);
  const before = calls;
  await fetchLogos(dir, { a: 'https://a.ir/' }, fake);
  assert.equal(calls, before, 'cached logos are not fetched again');
  assert.deepEqual(listLogos(join(dir, 'missing')), {});
});
