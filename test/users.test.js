import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildApp } from '../server.js';

const token = (response) => response.body.match(/name="csrf" value="([^"]+)"/)[1];

function sendForm(app, url, fields) {
  return app.inject({
    method: 'POST', url,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(fields).toString(),
  });
}

test('записи создаются, сохраняются после перезапуска, меняются и удаляются', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'antonenko-kt3-'));
  const database = join(dir, 'users.sqlite');
  let app = await buildApp({ database });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  const home = await app.inject('/');
  assert.equal(home.headers.location, '/users');
  assert.equal((await app.inject('/assets/styles.css')).statusCode, 200);
  assert.match((await app.inject('/users')).body, /Анна Иванова/);
  const create = await app.inject('/users/create');
  assert.match(create.body, /<form method="post" action="\/users">/);

  const created = await sendForm(app, '/users', {
    csrf: token(create), name: 'Тестовый пользователь', email: 'test@example.com',
  });
  assert.equal(created.statusCode, 303);

  await app.close();
  app = await buildApp({ database });
  const users = await app.inject('/users');
  assert.match(users.body, /test@example.com/);
  const edit = users.body.match(/href="(\/users\/\d+\/edit)" aria-label="Редактировать: Тестовый пользователь"/)[1];
  const editing = await app.inject(edit);
  assert.match(editing.body, /value="Тестовый пользователь"/);
  assert.equal((await sendForm(app, edit, {
    csrf: token(editing), name: 'Изменённый пользователь', email: 'edited@example.com',
  })).statusCode, 303);
  const edited = await app.inject('/users');
  assert.match(edited.body, /edited@example.com/);
  assert.doesNotMatch(edited.body, /test@example.com/);

  const remove = edit.replace('/edit', '/delete');
  assert.equal((await sendForm(app, remove, { csrf: token(edited) })).statusCode, 303);
  assert.doesNotMatch((await app.inject('/users')).body, /edited@example.com/);
  assert.equal((await app.inject(edit)).statusCode, 404);
});

test('форма сохраняет введённое имя и объясняет ошибки в адресе', async (t) => {
  const app = await buildApp({ database: ':memory:' });
  t.after(() => app.close());
  const csrf = token(await app.inject('/users/create'));
  const invalid = await sendForm(app, '/users', { csrf, name: 'Ирина', email: 'invalid' });
  assert.equal(invalid.statusCode, 400);
  assert.match(invalid.body, /value="Ирина"/);
  assert.match(invalid.body, /aria-describedby="email-error"/);
  const duplicate = await sendForm(app, '/users', { csrf, name: 'Ирина', email: 'ANNA@example.com' });
  assert.equal(duplicate.statusCode, 400);
  assert.match(duplicate.body, /таким адресом уже существует/);
});
