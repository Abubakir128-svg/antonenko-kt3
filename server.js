import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import formbody from '@fastify/formbody';
import view from '@fastify/view';
import pug from 'pug';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const localPath = (relative) => fileURLToPath(new URL(relative, import.meta.url));

export async function buildApp({ database = localPath('./users.sqlite') } = {}) {
  const app = Fastify();
  const db = new DatabaseSync(database);
  app.addHook('onClose', async () => { db.close(); });

  try {
    db.exec(`
      BEGIN;
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
        email TEXT NOT NULL COLLATE NOCASE UNIQUE
      );
    `);
    if (db.prepare('PRAGMA user_version').get().user_version === 0) {
      const seed = db.prepare('INSERT INTO users (name, email) VALUES (?, ?)');
      seed.run('Анна Иванова', 'anna@example.com');
      seed.run('Максим Петров', 'maxim@example.com');
      db.exec('PRAGMA user_version = 1');
    }
    db.exec('COMMIT');

    await app.register(fastifyStatic, { root: localPath('./public/'), prefix: '/assets/', index: false });
    await app.register(formbody);
    await app.register(view, { engine: { pug }, root: localPath('./views/'), viewExt: 'pug' });

    const queries = {
      list: db.prepare('SELECT id, name, email FROM users ORDER BY id'),
      find: db.prepare('SELECT id, name, email FROM users WHERE id = ?'),
      email: db.prepare('SELECT id FROM users WHERE email = ? AND id <> ?'),
      insert: db.prepare('INSERT INTO users (name, email) VALUES (?, ?)'),
      update: db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?'),
      remove: db.prepare('DELETE FROM users WHERE id = ?'),
    };
    const csrf = randomBytes(32).toString('base64url');
    const seeUsers = (reply) => reply.code(303).redirect('/users');
    const notFound = (reply) => reply.code(404).viewAsync('message', {
      title: 'Пользователь не найден', message: 'Запись отсутствует или уже удалена.',
    });

    app.addHook('preHandler', (request, reply, done) => {
      if (request.method === 'POST' && request.body?.csrf !== csrf) {
        reply.code(403).send('Обновите страницу и повторите отправку формы.');
        return;
      }
      done();
    });

    function renderForm(reply, user, errors = {}, status = 200) {
      const editing = Boolean(user.id);
      return reply.code(status).viewAsync('user-form', {
        title: editing ? 'Редактировать пользователя' : 'Создать пользователя',
        action: editing ? `/users/${user.id}/edit` : '/users',
        user, errors, csrf,
      });
    }

    function saveUser(request, reply, id) {
      const data = request.body ?? {};
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      const email = typeof data.email === 'string' ? data.email.trim() : '';
      const errors = {};
      if (!name || name.length > 100) errors.name = 'Введите имя длиной от 1 до 100 символов.';
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
        errors.email = 'Введите адрес электронной почты, например user@example.com.';
      } else if (queries.email.get(email, id ?? 0)) {
        errors.email = 'Пользователь с таким адресом уже существует.';
      }
      if (Object.keys(errors).length) return renderForm(reply, { id, name, email }, errors, 400);

      if (id) queries.update.run(name, email, id);
      else queries.insert.run(name, email);
      return seeUsers(reply);
    }

    app.get('/', (_request, reply) => reply.redirect('/users'));
    app.get('/api', (_request, reply) => reply.type('text/plain; charset=utf-8').send('Запрос прошел успешно'));
    app.get('/users', (_request, reply) => reply.viewAsync('users', {
      title: 'Пользователи', users: queries.list.all(), csrf,
    }));
    app.get('/users/create', (_request, reply) => renderForm(reply, { name: '', email: '' }));
    app.post('/users', (request, reply) => saveUser(request, reply));
    app.get('/users/:id/edit', (request, reply) => {
      const user = queries.find.get(request.params.id);
      return user ? renderForm(reply, user) : notFound(reply);
    });
    app.post('/users/:id/edit', (request, reply) => {
      const user = queries.find.get(request.params.id);
      return user ? saveUser(request, reply, user.id) : notFound(reply);
    });
    app.post('/users/:id/delete', (request, reply) => {
      const removed = queries.remove.run(request.params.id);
      return removed.changes ? seeUsers(reply) : notFound(reply);
    });

    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

if (process.argv[1] === localPath('./server.js')) {
  const server = await buildApp();
  const address = await server.listen({ host: '127.0.0.1', port: Number(process.env.PORT ?? 3000) });
  console.log(`Сервер запущен на ${address}`);
}
