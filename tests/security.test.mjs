// Auditoría de seguridad estática (Fase 6): verifica que no haya claves secretas en archivos públicos.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const PUBLIC_FILES = [
  'index.html', 'carrito.html', 'pqr.html', 'app.js', 'checkout.js', 'site.js',
  'supabase-config.js', 'supabase-client.js', 'admin/index.html', 'admin/admin.js', 'legal/legal.js'
];

test('ningún archivo público contiene claves secretas ni service_role', () => {
  const forbidden = [/sb_secret_[A-Za-z0-9_-]{8,}/, /service_role['"\s:=]+eyJ/, /EMAILJS_PRIVATE_KEY\s*=/];
  for (const rel of PUBLIC_FILES) {
    const full = path.resolve(rel);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, 'utf8');
    for (const pattern of forbidden) {
      assert.equal(pattern.test(content), false, `Posible secreto expuesto en ${rel}`);
    }
  }
});

test('netlify.toml define encabezados HSTS, CSP, X-Frame-Options y noindex para /admin', () => {
  const toml = fs.readFileSync(path.resolve('netlify.toml'), 'utf8');
  assert.match(toml, /Strict-Transport-Security/);
  assert.match(toml, /Content-Security-Policy/);
  assert.match(toml, /X-Frame-Options = "DENY"/);
  assert.match(toml, /X-Robots-Tag = "noindex, nofollow"/);
});
