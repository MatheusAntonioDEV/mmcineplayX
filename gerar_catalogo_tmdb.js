// language: JavaScript, file: gerar_catalogo_tmdb.js, target: Node.js 18+
// Uso: node gerar_catalogo_tmdb.js
// Requer Node 18+ (fetch global). Edite TMDB_API_KEY se necessário.

const fs = require('fs');
const path = require('path');

const TMDB_API_KEY = '00107471ff5d7366970d39e8a7bf635d';
const TMDB_LANG = 'pt-BR';
const TMDB_IMG = 'https://image.tmdb.org/t/p/';

// Quantidade de páginas (20 itens por página)
const MOVIE_PAGES = 5;   // 100 filmes populares
const TV_PAGES = 5;      // 100 séries populares
const TV_SEASONS = 1;    // puxar apenas a 1ª temporada de cada série

const CATALOG_PATH = path.join(__dirname, 'catalog.json');

const GENRE_MAPS = { movie: {}, tv: {} };

function slugify(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

async function tmdb(pathname, params = {}) {
  const url = new URL(`https://api.themoviedb.org/3${pathname}`);
  url.searchParams.set('api_key', TMDB_API_KEY);
  url.searchParams.set('language', TMDB_LANG);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null) url.searchParams.set(k, v);
  });
  const r = await fetch(url.toString());
  if (!r.ok) throw new Error(`TMDB ${pathname} -> HTTP ${r.status}`);
  return r.json();
}

async function loadGenreMaps() {
  const [mv, tv] = await Promise.all([
    tmdb('/genre/movie/list'),
    tmdb('/genre/tv/list')
  ]);
  (mv.genres || []).forEach(g => { GENRE_MAPS.movie[g.id] = g.name; });
  (tv.genres || []).forEach(g => { GENRE_MAPS.tv[g.id] = g.name; });
}

function genresFromIds(type, ids) {
  const map = GENRE_MAPS[type] || {};
  return (ids || []).map(id => map[id]).filter(Boolean);
}

function metaFromMovie(m) {
  const genres = (Array.isArray(m.genres) && m.genres.length)
    ? m.genres.map(g => g.name).filter(Boolean)
    : genresFromIds('movie', m.genre_ids);
  return {
    tmdbId: m.id,
    tmdbType: 'movie',
    tmdbTitle: m.title || m.name || '',
    overview: m.overview || '',
    voteAverage: m.vote_average || 0,
    posterUrl: m.poster_path ? `${TMDB_IMG}w500${m.poster_path}` : '',
    backdropUrl: m.backdrop_path ? `${TMDB_IMG}w1280${m.backdrop_path}` : '',
    releaseYear: (m.release_date || '').slice(0, 4) || '',
    genres
  };
}
function metaFromTvShow(t) {
  const genres = (t.genres || []).map(g => g.name).filter(Boolean);
  return {
    tmdbId: t.id,
    tmdbType: 'tv',
    tmdbTitle: t.name || t.title || '',
    overview: t.overview || '',
    voteAverage: t.vote_average || 0,
    posterUrl: t.poster_path ? `${TMDB_IMG}w500${t.poster_path}` : '',
    backdropUrl: t.backdrop_path ? `${TMDB_IMG}w1280${t.backdrop_path}` : '',
    releaseYear: (t.first_air_date || '').slice(0, 4) || '',
    genres
  };
}

async function fetchPopularMovies(existing) {
  const out = [];
  for (let p = 1; p <= MOVIE_PAGES; p++) {
    const data = await tmdb('/movie/popular', { page: p });
    for (const m of data.results || []) {
      const id = `mov-tmdb-${m.id}`;
      const exists = existing.find(e => e.id === id || (e.type === 'movie' && e.tmdbId === m.id));
      if (exists) continue; // não sobrescreve o que já existe
      out.push({
        id,
        type: 'movie',
        title: m.title || m.name || '',
        series: '',
        season: 0,
        episode: 0,
        year: parseInt((m.release_date || '').slice(0, 4), 10) || 0,
        videoId: '',
        driveId: '',
        odyseeUrl: '',
        ...metaFromMovie(m)
      });
    }
    await new Promise(r => setTimeout(r, 150));
  }
  return out;
}

async function fetchPopularTv(existing) {
  const out = [];
  for (let p = 1; p <= TV_PAGES; p++) {
    const data = await tmdb('/tv/popular', { page: p });
    for (const t of data.results || []) {
      const seriesName = t.name || t.title || '';
      const slug = slugify(seriesName);
      if (!slug) continue;
      // detalhes da série para pegar temporadas e gêneros
      let details;
      try { details = await tmdb(`/tv/${t.id}`); } catch { continue; }
      const meta = metaFromTvShow(details);
      const seasons = (details.seasons || [])
        .filter(s => s.season_number > 0)
        .sort((a, b) => a.season_number - b.season_number)
        .slice(0, TV_SEASONS);

      for (const season of seasons) {
        let epData;
        try { epData = await tmdb(`/tv/${t.id}/season/${season.season_number}`); } catch { continue; }
        for (const ep of epData.episodes || []) {
          const epId = `ep-${slug}-s${String(season.season_number).padStart(2, '0')}-e${String(ep.episode_number).padStart(3, '0')}`;
          const exists = existing.find(e => e.id === epId);
          if (exists) continue;
          out.push({
            id: epId,
            type: 'series',
            title: ep.name || `Episódio ${ep.episode_number}`,
            series: seriesName,
            season: season.season_number,
            episode: ep.episode_number,
            year: parseInt((details.first_air_date || '').slice(0, 4), 10) || 0,
            videoId: '',
            driveId: '',
            odyseeUrl: '',
            ...meta,
            overview: ep.overview || meta.overview
          });
        }
        await new Promise(r => setTimeout(r, 150));
      }
    }
  }
  return out;
}

(async () => {
  let existing = [];
  if (fs.existsSync(CATALOG_PATH)) {
    try {
      const raw = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf-8'));
      if (Array.isArray(raw)) existing = raw;
    } catch (e) {
      console.warn('Aviso: catalog.json existente não pôde ser lido:', e.message);
    }
  }

  console.log('Carregando lista de gêneros do TMDB...');
  await loadGenreMaps();

  console.log('Buscando filmes populares no TMDB...');
  const movies = await fetchPopularMovies(existing);
  console.log(`  ${movies.length} novos filmes`);

  console.log('Buscando séries populares no TMDB (com 1ª temporada)...');
  const series = await fetchPopularTv([...existing, ...movies]);
  console.log(`  ${series.length} novos episódios de série`);

  const all = [...existing, ...movies, ...series];
  fs.writeFileSync(CATALOG_PATH, JSON.stringify(all, null, 2), 'utf-8');
  console.log(`catalog.json gravado com ${all.length} itens (${existing.length} existentes + ${movies.length} filmes + ${series.length} episódios).`);
})().catch(err => {
  console.error('Erro:', err.message);
  process.exit(1);
});
