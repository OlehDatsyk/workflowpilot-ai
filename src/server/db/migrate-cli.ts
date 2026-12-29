import { runMigrations } from './migrate';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
runMigrations(url, process.env.DATABASE_SSL === 'true').then(
  () => console.log('Database migrations are up to date.'),
  (error) => {
    console.error('Migration failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
