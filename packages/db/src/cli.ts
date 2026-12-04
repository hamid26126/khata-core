import { migrate } from './migrate.ts';

const direction = process.argv[2] === 'down' ? 'down' : 'up';
const count = direction === 'down' ? 1 : Infinity;
const url = process.env['DATABASE_URL'];

if (url === undefined || url === '') {
  console.error(
    'DATABASE_URL is not set. Copy .env.example to .env and export it, or run `npm run dev:db`.',
  );
  process.exit(1);
}

await migrate(url, direction, count);
console.log(direction === 'up' ? 'Migrations applied.' : 'Reverted the latest migration.');
