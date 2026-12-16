// Load the research-scale corpus (scripts/seed/research.ts) into a dedicated
// research database and export the files the Python ranking pipeline reads.
//
// The target database comes from backend/.env.research (DATABASE_URL), never from
// .env, and its name must contain "research": loading TRUNCATEs every app table.
//
//   npm run research:db                         apply migrations to the research DB
//   npm run seed:research                       build, export and load (full scale)
//   npm run seed:research -- --export-only      only write ../ranking/data files
//   npm run seed:research -- --dry-run          print counts
//   options: --seed=N --scale=X --popularity-bias=X --noise=X --local-bias=X
//            --now=ISO (default: now) --out=DIR (default: ../ranking/data)
//
// Files written to --out:
//   manifest.json        generator options + `now`, so a run is reproducible
//   entities.jsonl       one line per profile/show/listing/post (attributes for gen_text.py)
//   interactions.jsonl   the timestamped interaction log (training data)
//   taste_profiles.json  hidden ground truth -- rankers must never read it
//   genres.json, cities.json  lookups for the search corpus
// If <out>/text_cache.jsonl exists (written by ranking/backline_rank/labeling/gen_text.py), its
// LLM-written names, bios, notes and descriptions replace the templated text.
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyTextCache, buildResearchPlan, researchCounts, RESEARCH_DEFAULTS, RESEARCH_PREFIX,
  type ResearchOptions, type ResearchPlan, type Ref, type TextOverride,
} from './seed/research';
import { RESEARCH_CITIES } from './seed/research-fixtures';
import { GENRE_SEED } from '../src/lib/genres.seed';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const num = (name: string) => (opt(name) === undefined ? undefined : Number(opt(name)));

const IMAGE_VARIANTS = 24;
const CHUNK = 1000;
const SEED_PASSWORD = 'password';

const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

function exportFiles(plan: ResearchPlan, outDir: string, manifest: object) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonl = (file: string, rows: unknown[]) =>
    fs.writeFileSync(path.join(outDir, file), rows.map(r => JSON.stringify(r)).join('\n') + '\n');

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const bandName = new Map(plan.bands.map(b => [b.id, b.name]));
  const venueName = new Map(plan.venues.map(v => [v.id, v.name]));
  jsonl('entities.jsonl', [
    ...plan.users.map(u => ({ kind: 'USER', id: u.id, name: u.name, username: u.username, city: u.city, role: u.role, crafts: u.crafts.map(c => c.craft), bio: u.bio })),
    ...plan.bands.map(b => ({ kind: 'BAND', id: b.id, name: b.name, city: b.city, genres: b.genres, popularity: b.popularity, bio: b.bio })),
    ...plan.venues.map(v => ({ kind: 'VENUE', id: v.id, name: v.name, city: v.city, capacity: v.capacity, bio: v.bio })),
    ...plan.shows.map(s => ({
      kind: 'SHOW', id: s.id, city: s.city, date: s.date, status: s.status, createdAt: s.createdAt, createdBy: s.createdBy,
      lineup: s.lineup.map(id => ({ id, name: bandName.get(id) })),
      venue: s.venueId ? { id: s.venueId, name: venueName.get(s.venueId) } : { name: s.venueName }, notes: s.notes,
    })),
    ...plan.listings.map(l => ({ kind: 'LISTING', id: l.id, city: l.city, category: l.category, listingKind: l.kind, price: l.price, status: l.status, lat: l.latitude, lng: l.longitude, title: l.title, description: l.description })),
    ...plan.posts.map(p => ({ kind: 'POST', id: p.id, owner: p.owner, city: p.city, showId: p.showId, caption: p.caption, createdAt: p.createdAt })),
  ]);
  jsonl('interactions.jsonl', plan.events);
  fs.writeFileSync(path.join(outDir, 'taste_profiles.json'), JSON.stringify(plan.tasteProfiles));
  // Lookups for the search corpus: genre names/aliases and city -> state/coords.
  fs.writeFileSync(path.join(outDir, 'genres.json'), JSON.stringify(GENRE_SEED));
  fs.writeFileSync(path.join(outDir, 'cities.json'), JSON.stringify(RESEARCH_CITIES));
}

async function load(plan: ResearchPlan) {
  // Imported lazily: the Prisma client reads DATABASE_URL when it is constructed.
  const { prisma } = await import('../src/lib/prisma');
  const { resolveScene } = await import('../src/lib/scenes');
  const { syncGenreSeed } = await import('../src/lib/genres');
  const bcrypt = (await import('bcrypt')).default;
  const { postImage } = await import('./seed/png');

  try {
    // Wipe every app table except the migration log and the shared taxonomies.
    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public'
      AND tablename NOT IN ('_prisma_migrations', 'Genre', 'Scene')`;
    if (tables.length) {
      await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map(t => `"${t.tablename}"`).join(', ')} CASCADE`);
    }
    console.log(`Truncated ${tables.length} tables.`);

    await syncGenreSeed();
    const genreId = new Map((await prisma.genre.findMany({ select: { id: true, slug: true } })).map(g => [g.slug, g.id]));
    const sceneId = new Map<string, string>();
    for (const c of RESEARCH_CITIES) {
      const country = 'USA';
      const scene = await resolveScene({ city: c.name, state: c.state, country });
      if (!scene) throw new Error(`Could not resolve a scene for ${c.name}`);
      if (scene.latitude == null || scene.longitude == null) {
        await prisma.scene.update({ where: { id: scene.id }, data: { latitude: c.lat, longitude: c.lng } });
      }
      sceneId.set(c.key, scene.id);
    }
    const city = new Map(RESEARCH_CITIES.map(c => [c.key, c]));
    const place = (key: string) => ({ city: city.get(key)!.name, state: city.get(key)!.state, country: 'USA', sceneId: sceneId.get(key)! });
    const owner = (r: Ref, prefix: 'owner' | 'createdBy' | 'author') => ({
      [`${prefix}UserId`]: r.type === 'USER' ? r.id : null,
      [`${prefix}BandId`]: r.type === 'BAND' ? r.id : null,
      [`${prefix}VenueId`]: r.type === 'VENUE' ? r.id : null,
    });
    const insert = async (label: string, rows: unknown[], write: (batch: any[]) => Promise<unknown>) => {
      for (const batch of chunks(rows)) await write(batch);
      console.log(`  ${label.padEnd(16)} ${rows.length}`);
    };

    const password = await bcrypt.hash(SEED_PASSWORD, 12);
    await insert('users', plan.users, data => prisma.user.createMany({
      data: data.map(u => ({ id: u.id, accountType: 'USER', username: u.username, name: u.name, email: u.email, password, bio: u.bio, ...place(u.city) })),
    }));
    await insert('crafts', plan.users.flatMap(u => u.crafts.map((c, position) => ({ userId: u.id, ...c, position }))),
      data => prisma.userCraft.createMany({ data }));
    await insert('bands', plan.bands, data => prisma.band.createMany({
      data: data.map(b => ({ id: b.id, accountType: 'BAND', name: b.name, bio: b.bio, ...place(b.city) })),
    }));
    await insert('bandGenres', plan.bands.flatMap(b => b.genres.map((slug, position) => ({ bandId: b.id, genreId: genreId.get(slug)!, position }))),
      data => prisma.bandGenre.createMany({ data }));
    await insert('bandMembers', plan.bandMembers, data => prisma.bandMember.createMany({ data }));
    await insert('venues', plan.venues, data => prisma.venue.createMany({
      data: data.map(v => ({
        id: v.id, accountType: 'VENUE', name: v.name, bio: v.bio, address: v.address, capacity: v.capacity,
        latitude: v.latitude, longitude: v.longitude, ...place(v.city),
      })),
    }));
    await insert('venueReps', plan.venueReps, data => prisma.venueRepresentative.createMany({ data }));

    const bandName = new Map(plan.bands.map(b => [b.id, b.name]));
    await insert('shows', plan.shows, data => prisma.show.createMany({
      data: data.map(s => ({
        id: s.id, date: s.date, doors: s.doors, status: s.status, notes: s.notes,
        venueId: s.venueId, venueName: s.venueName, venueAddress: s.venueAddress,
        bandLineup: s.lineup.map(id => bandName.get(id)).join(', '),
        ...owner(s.createdBy, 'createdBy'), createdAt: s.createdAt, ...place(s.city),
      })),
    }));
    await insert('showBands', plan.shows.flatMap(s => s.lineup.map((bandId, i) => ({ showId: s.id, bandId, role: i === 0 ? 'HEADLINER' : 'SUPPORT' }))),
      data => prisma.showBand.createMany({ data }));

    const uploadsDir = path.join(backendDir, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    for (let i = 0; i < IMAGE_VARIANTS; i++) {
      const hueA = (i * 47) % 360;
      fs.writeFileSync(path.join(uploadsDir, `rs-post-${i}.png`), postImage({ hueA, hueB: (hueA + 120) % 360, style: i % 3 }));
    }
    const postUrl = (i: number) => `/uploads/rs-post-${i % IMAGE_VARIANTS}.png`;
    await insert('posts', plan.posts, data => prisma.post.createMany({
      data: data.map(p => ({
        id: p.id, url: postUrl(Number(p.id.split('_').pop())), type: 'PHOTO' as const, caption: p.caption,
        uploaderUserId: p.uploaderUserId, ...owner(p.owner, 'owner'), showId: p.showId, sceneId: sceneId.get(p.city)!, createdAt: p.createdAt,
      })),
    }));
    await insert('postMedia', plan.posts, data => prisma.postMedia.createMany({
      data: data.map(p => ({ postId: p.id, url: postUrl(Number(p.id.split('_').pop())), type: 'PHOTO' as const, position: 0, createdAt: p.createdAt })),
    }));
    await insert('listings', plan.listings, data => prisma.listing.createMany({
      data: data.map(l => ({
        id: l.id, title: l.title, description: l.description, category: l.category, kind: l.kind, price: l.price,
        openToTrades: l.openToTrades, status: l.status, latitude: l.latitude, longitude: l.longitude,
        city: city.get(l.city)!.name, state: city.get(l.city)!.state, country: 'USA',
        ...owner(l.owner, 'createdBy'), createdAt: l.createdAt,
      })),
    }));

    // Derived state: the interaction log replayed into the app's tables.
    const ev = (action: string) => plan.events.filter(e => e.action === action);
    await insert('follows', ev('FOLLOW'), data => prisma.follow.createMany({
      data: data.map(e => ({
        followerType: e.actor.type, followeeType: e.target.type as Ref['type'], createdAt: e.t,
        followerUserId: e.actor.type === 'USER' ? e.actor.id : null,
        followerBandId: e.actor.type === 'BAND' ? e.actor.id : null,
        followerVenueId: e.actor.type === 'VENUE' ? e.actor.id : null,
        followeeUserId: e.target.type === 'USER' ? e.target.id : null,
        followeeBandId: e.target.type === 'BAND' ? e.target.id : null,
        followeeVenueId: e.target.type === 'VENUE' ? e.target.id : null,
      })),
    }));
    // followerType is lowercase: that is what the scene endpoints store.
    await insert('sceneFollows', ev('SCENE_FOLLOW'), data => prisma.sceneFollow.createMany({
      data: data.map(e => ({ followerId: e.actor.id, followerType: e.actor.type.toLowerCase(), sceneId: sceneId.get(e.target.id)!, createdAt: e.t })),
    }));
    await insert('rsvps', ev('RSVP'), async data => {
      const showIds = data.map(e => e.target.id);
      const userIds = data.map(e => e.actor.id);
      // Implicit many-to-many table: A = Show, B = User.
      await prisma.$executeRaw`INSERT INTO "_showRsvpByUser" ("A", "B") SELECT * FROM unnest(${showIds}::text[], ${userIds}::text[])`;
    });
    await insert('showReposts', ev('REPOST'), data => prisma.showRepost.createMany({
      data: data.map(e => ({ showId: e.target.id, reposterType: e.actor.type, reposterId: e.actor.id, createdAt: e.t })),
    }));
    await insert('postLikes', ev('LIKE'), data => prisma.postLike.createMany({
      data: data.map(e => ({ postId: e.target.id, likerType: e.actor.type, likerId: e.actor.id, createdAt: e.t })),
    }));
    await insert('postComments', ev('COMMENT'), data => prisma.postComment.createMany({
      data: data.map(e => ({ postId: e.target.id, text: e.text ?? '', commenterUserId: e.actor.id, ...owner(e.actor, 'author'), createdAt: e.t })),
    }));
    await insert('listingSaves', ev('SAVE'), data => prisma.listingSave.createMany({
      data: data.map(e => ({ listingId: e.target.id, saverType: e.actor.type, saverId: e.actor.id, createdAt: e.t })),
    }));
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run with NODE_ENV=production.');

  const options: ResearchOptions = {
    seed: num('seed'), scale: num('scale'), popularityBias: num('popularity-bias'), noise: num('noise'), localBias: num('local-bias'),
  };
  for (const [k, v] of Object.entries(options)) {
    if (v === undefined) delete options[k as keyof ResearchOptions];
    else if (!Number.isFinite(v)) throw new Error(`--${k} must be a number`);
  }
  const now = opt('now') ? new Date(opt('now')!) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error('--now must be an ISO date');
  const outDir = path.resolve(backendDir, opt('out') ?? '../ranking/data');

  const plan = buildResearchPlan(now, options);
  const cachePath = path.join(outDir, 'text_cache.jsonl');
  if (fs.existsSync(cachePath)) {
    const overrides = fs.readFileSync(cachePath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as TextOverride);
    applyTextCache(plan, overrides.filter(o => o.id?.startsWith(RESEARCH_PREFIX)));
    console.log(`Applied ${overrides.length} LLM text override(s) from ${cachePath}.`);
  }

  if (flag('dry-run')) {
    console.table(researchCounts(plan));
    return;
  }

  exportFiles(plan, outDir, { now, options: { ...RESEARCH_DEFAULTS, ...options }, counts: researchCounts(plan) });
  console.log(`Exported entities, interactions and taste profiles to ${outDir}.`);
  if (flag('export-only')) return;

  const envPath = path.join(backendDir, '.env.research');
  const { parsed } = dotenv.config({ path: envPath, override: true });
  const url = parsed?.DATABASE_URL;
  if (!url) throw new Error(`${envPath} must define DATABASE_URL for the research database.`);
  const dbName = new URL(url).pathname.slice(1);
  if (!dbName.includes('research')) {
    throw new Error(`Refusing to truncate "${dbName}": the research database name must contain "research".`);
  }
  console.log(`Loading into ${new URL(url).host}/${dbName} ...`);
  await load(plan);
  console.table(researchCounts(plan));
}

main().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
