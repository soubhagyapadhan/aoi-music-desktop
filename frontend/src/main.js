import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';
import { parseBlob } from 'music-metadata';

(() => {
  const $ = (id) => document.getElementById(id);
  const audio = $('audio');
  const DB_NAME = 'aoi-music-db';
  const DB_VERSION = 1;
  let db;
  let tracks = [];
  let playlists = [];
  let currentId = null;
  let queue = [];
  let view = 'home';
  let activePlaylist = null;
  let shuffle = false;
  let repeat = false;
  let toastTimer;
  let objectUrls = new Map();
  let coverUrls = new Map();
  const ffmpeg = new FFmpeg();
  let ffmpegLoadPromise;

  const openDB = () => new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const d = request.result;
      if (!d.objectStoreNames.contains('tracks')) d.createObjectStore('tracks', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('playlists')) d.createObjectStore('playlists', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const store = (name, mode = 'readonly') => db.transaction(name, mode).objectStore(name);
  const getAll = (name) => new Promise((resolve, reject) => { const r = store(name).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const put = (name, value) => new Promise((resolve, reject) => { const r = store(name, 'readwrite').put(value); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error); });
  const del = (name, key) => new Promise((resolve, reject) => { const r = store(name, 'readwrite').delete(key); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error); });
  const makeId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const formatTime = (n) => { if (!Number.isFinite(n)) return '0:00'; const m = Math.floor(n / 60); return `${m}:${String(Math.floor(n % 60)).padStart(2, '0')}`; };
  const notify = (message) => { $('toast').textContent = message; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2400); };
  const urlFor = (track) => { if (!objectUrls.has(track.id)) objectUrls.set(track.id, URL.createObjectURL(track.playbackBlob || track.blob)); return objectUrls.get(track.id); };
  const coverUrlFor = (track) => { if (!coverUrls.has(track.id)) coverUrls.set(track.id, URL.createObjectURL(track.cover)); return coverUrls.get(track.id); };
  const currentTrack = () => tracks.find(t => t.id === currentId);
  const trackName = (file) => file.name.replace(/\.[^.]+$/, '');
  const parseTrack = (file) => ({ id: makeId(), title: trackName(file), artist: 'Unknown artist', album: 'Local files', name: file.name, type: file.type, size: file.size, addedAt: Date.now(), plays: 0, lastPlayed: 0, favorite: false, blob: file });
  const artworkHue = (track) => [...track.title].reduce((hue, char) => (hue * 31 + char.charCodeAt(0)) % 360, 24);
  function artworkContents(track) {
    return track.cover
      ? `<img src="${escapeHtml(coverUrlFor(track))}" alt="" loading="lazy" />`
      : `<span>${escapeHtml(track.title.trim().charAt(0).toUpperCase() || '♫')}</span>`;
  }
  function artworkMarkup(track, className = 'song-cover') {
    return `<div class="${className} album-art ${track.cover ? 'has-artwork' : 'generated-art'}" style="--art-hue:${artworkHue(track)}">${artworkContents(track)}</div>`;
  }
  function setArtwork(element, track) {
    element.classList.toggle('has-artwork', !!track.cover);
    element.classList.toggle('generated-art', !track.cover);
    element.style.setProperty('--art-hue', artworkHue(track));
    element.innerHTML = artworkContents(track);
  }
  async function extractMetadata(track) {
    try {
      const { common } = await parseBlob(track.blob);
      track.title = common.title?.trim() || track.title;
      track.artist = common.artist?.trim() || common.artists?.join(', ') || track.artist;
      track.album = common.album?.trim() || track.album;
      const picture = common.picture?.[0];
      if (picture?.data?.length) track.cover = new Blob([picture.data], { type: picture.format || 'image/jpeg' });
    } catch (error) {
      console.warn(`Could not read tags or cover art from ${track.name}.`, error);
    }
    track.metadataLoaded = true;
  }
  const audioMimeTypes = {
    mp3: 'audio/mpeg', flac: 'audio/flac', wav: 'audio/wav', wave: 'audio/wav', aac: 'audio/aac',
    m4a: 'audio/mp4', m4b: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
    aif: 'audio/aiff', aiff: 'audio/aiff', aifc: 'audio/aiff', wma: 'audio/x-ms-wma',
    webm: 'audio/webm', mp4: 'audio/mp4', amr: 'audio/amr', caf: 'audio/x-caf',
    au: 'audio/basic', ac3: 'audio/ac3', eac3: 'audio/eac3', mka: 'audio/x-matroska'
  };
  function browserCanPlay(track) {
    const extension = track.name.split('.').pop().toLowerCase();
    const mime = track.type.startsWith('audio/') ? track.type : audioMimeTypes[extension];
    return !!mime && audio.canPlayType(mime) !== '';
  }
  async function getFFmpeg() {
    if (!ffmpegLoadPromise) {
      const core = new URL('ffmpeg/ffmpeg-core.js', document.baseURI).href;
      const wasm = new URL('ffmpeg/ffmpeg-core.wasm', document.baseURI).href;
      ffmpegLoadPromise = Promise.all([
        toBlobURL(core, 'text/javascript'),
        toBlobURL(wasm, 'application/wasm')
      ]).then(([coreURL, wasmURL]) => ffmpeg.load({ coreURL, wasmURL }))
        .then(() => ffmpeg)
        .catch(error => {
          ffmpegLoadPromise = null;
          throw error;
        });
    }
    return ffmpegLoadPromise;
  }
  async function transcodeTrack(track) {
    const engine = await getFFmpeg();
    const extension = track.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || 'bin';
    const inputName = `input-${makeId()}.${extension}`;
    const outputName = `output-${makeId()}.mp3`;
    let inputWritten = false;
    let outputMayExist = false;
    try {
      await engine.writeFile(inputName, new Uint8Array(await track.blob.arrayBuffer()));
      inputWritten = true;
      const exitCode = await engine.exec(['-i', inputName, '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-q:a', '2', outputName]);
      outputMayExist = true;
      if (exitCode !== 0) throw new Error(`FFmpeg failed with exit code ${exitCode}.`);
      const bytes = await engine.readFile(outputName);
      if (typeof bytes === 'string') throw new Error('FFmpeg returned invalid audio data.');
      const previousUrl = objectUrls.get(track.id);
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      track.playbackBlob = new Blob([bytes], { type: 'audio/mpeg' });
      objectUrls.delete(track.id);
      await put('tracks', track);
      return track.playbackBlob;
    } finally {
      for (const [name, exists] of [[outputName, outputMayExist], [inputName, inputWritten]]) {
        if (exists) {
          try { await engine.deleteFile(name); }
          catch (error) { console.warn(`Could not clear temporary decoder file ${name}.`, error); }
        }
      }
    }
  }
  const fingerprint = async (blob) => {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  };
  async function fingerprintTrack(track) {
    if (!track.fingerprint) {
      track.fingerprint = await fingerprint(track.blob);
      await put('tracks', track);
    }
    return track.fingerprint;
  }
  async function mergeDuplicateTracks(matches) {
    const keep = matches.find(track => track.id === currentId) || matches[0];
    const duplicates = matches.filter(track => track.id !== keep.id);
    if (!duplicates.length) return;
    const duplicateIds = new Set(duplicates.map(track => track.id));
    for (const playlist of playlists) {
      const trackIds = [...new Set(playlist.trackIds.map(id => duplicateIds.has(id) ? keep.id : id))];
      if (trackIds.length !== playlist.trackIds.length || trackIds.some((id, i) => id !== playlist.trackIds[i])) {
        playlist.trackIds = trackIds;
        await put('playlists', playlist);
      }
    }
    for (const track of duplicates) {
      await del('tracks', track.id);
      const url = objectUrls.get(track.id);
      if (url) URL.revokeObjectURL(url);
      objectUrls.delete(track.id);
      const coverUrl = coverUrls.get(track.id);
      if (coverUrl) URL.revokeObjectURL(coverUrl);
      coverUrls.delete(track.id);
    }
    tracks = tracks.filter(track => !duplicateIds.has(track.id));
    queue = [...new Set(queue.map(id => duplicateIds.has(id) ? keep.id : id))];
    if (duplicateIds.has(currentId)) currentId = keep.id;
  }
  async function removeExistingDuplicates() {
    const groups = new Map();
    for (const track of tracks) {
      const key = `${track.size}\0${track.name.toLowerCase()}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(track);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const byFingerprint = new Map();
      for (const track of group) {
        const hash = await fingerprintTrack(track);
        if (!byFingerprint.has(hash)) byFingerprint.set(hash, []);
        byFingerprint.get(hash).push(track);
      }
      for (const matches of byFingerprint.values()) await mergeDuplicateTracks(matches);
    }
  }

  async function addFiles(files) {
    const accepted = [...files].filter(f => f.type.startsWith('audio/') || /\.(mp3|flac|wav|wave|aac|m4a|m4b|ogg|oga|opus|aif|aiff|aifc|ape|asf|au|caf|dff|dsf|mpc|mka|mkv|tta|voc|wma|wv|ac3|eac3|amr|3gp|webm|mp4)$/i.test(f.name));
    if (!accepted.length) return notify('No supported audio files selected.');
    let added = 0;
    let skipped = 0;
    let failed = false;
    for (const file of accepted) {
      try {
        const hash = await fingerprint(file);
        const sameContent = [];
        for (const track of tracks) {
          if (track.size === file.size && await fingerprintTrack(track) === hash) sameContent.push(track);
        }
        if (sameContent.length) {
          await mergeDuplicateTracks(sameContent);
          skipped++;
          continue;
        }
        const track = { ...parseTrack(file), fingerprint: hash };
        await extractMetadata(track);
        await put('tracks', track);
        tracks.push(track);
        added++;
      } catch (err) {
        console.error(err);
        failed = true;
        break;
      }
    }
    refresh();
    const addedMessage = `${added} ${added === 1 ? 'song' : 'songs'} added`;
    const skippedMessage = `${skipped} duplicate ${skipped === 1 ? 'song' : 'songs'} skipped`;
    if (failed) {
      const results = [];
      if (added) results.push(addedMessage);
      if (skipped) results.push(skippedMessage);
      results.push('Some files could not be checked or saved');
      return notify(`${results.join('; ')}.`);
    }
    notify(skipped ? `${added ? `${addedMessage}; ` : ''}${skippedMessage}.` : `${addedMessage} to your library.`);
  }

  function setView(next, playlistId = null) {
    view = next; activePlaylist = playlistId;
    document.body.classList.toggle('now-playing-active', next === 'player');
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === next || (next === 'playlist' && b.dataset.view === 'all')));
    if (next === 'home') $('view-home').classList.add('active');
    else if (next === 'all' || next === 'favorites' || next === 'recent') {
      $('view-library').classList.add('active');
      const labels = { all: ['All songs', 'Every track in one place.'], favorites: ['Favorites', 'The songs you love most.'], recent: ['Recently played', 'Your listening history.'] };
      $('library-title').textContent = labels[next][0]; $('library-subtitle').textContent = labels[next][1]; renderLibrary();
    } else if (next === 'playlist') {
      $('view-playlist').classList.add('active'); const p = playlists.find(x => x.id === playlistId);
      $('playlist-title').textContent = p?.name || 'Playlist'; $('playlist-subtitle').textContent = `${(p?.trackIds || []).length} songs in this playlist`;
      renderPlaylist();
    } else if (next === 'player') {
      $('view-player').classList.add('active');
      renderNowPlaying();
    }
    $('sidebar').classList.remove('open');
  }

  function songRow(t, index, context = 'library') {
    return `<div class="song-row" data-track="${escapeHtml(t.id)}"><div class="song-main" data-play="${escapeHtml(t.id)}">${artworkMarkup(t)}<div class="song-copy"><span class="song-title">${escapeHtml(t.title)}</span><span class="song-artist">${escapeHtml(t.artist)}</span></div></div><div class="song-album">${escapeHtml(t.album || 'Local files')}</div><span class="song-duration" data-duration="${escapeHtml(t.id)}">—:—</span><div class="song-actions"><button class="mini-action ${t.favorite ? 'liked' : ''}" data-like="${escapeHtml(t.id)}" aria-label="Toggle favorite">${t.favorite ? '<svg class="icon"><use href="#icon-heart-filled"/></svg>' : '<svg class="icon"><use href="#icon-heart"/></svg>'}</button></div></div>`;
  }
  function renderRows(target, list, emptyTitle = 'No songs yet', emptyText = 'Add music from your device to see it here.') {
    const el = $(target);
    if (!list.length) { el.innerHTML = `<div class="empty-state"><div class="empty-symbol">♫</div><h2>${emptyTitle}</h2><p>${emptyText}</p><button class="hero-button" data-add-files>＋ Add music</button></div>`; return; }
    el.innerHTML = list.map((t, i) => songRow(t, i)).join('');
    list.forEach(t => { const probe = new Audio(); probe.preload = 'metadata'; probe.src = urlFor(t); probe.addEventListener('loadedmetadata', () => { const d = document.querySelector(`[data-duration="${CSS.escape(t.id)}"]`); if (d) d.textContent = formatTime(probe.duration); probe.removeAttribute('src'); probe.load(); }, { once: true }); probe.addEventListener('error', () => { const d = document.querySelector(`[data-duration="${CSS.escape(t.id)}"]`); if (d) d.textContent = '—:—'; }, { once: true }); });
  }
  function filteredTracks() {
    const query = $('search').value.trim().toLowerCase();
    let list = [...tracks];
    if (view === 'favorites') list = list.filter(t => t.favorite);
    if (view === 'recent') list = list.filter(t => t.lastPlayed).sort((a,b) => b.lastPlayed - a.lastPlayed);
    if (query) list = list.filter(t => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(query));
    const sort = $('sort-select').value;
    if (sort === 'title') list.sort((a,b) => a.title.localeCompare(b.title));
    if (sort === 'artist') list.sort((a,b) => a.artist.localeCompare(b.artist));
    if (sort === 'added') list.sort((a,b) => b.addedAt - a.addedAt);
    return list;
  }
  function renderLibrary() { const list = filteredTracks(); $('library-count').textContent = `${list.length} ${list.length === 1 ? 'song' : 'songs'}`; renderRows('library-songs', list, view === 'favorites' ? 'No favorites yet' : view === 'recent' ? 'Nothing played yet' : 'Your library is empty'); }
  function renderPlaylist() { const p = playlists.find(x => x.id === activePlaylist); const list = (p?.trackIds || []).map(id => tracks.find(t => t.id === id)).filter(Boolean); renderRows('playlist-songs', list, 'This playlist is empty', 'Add tracks from your library to this playlist.'); }
  function renderHome() { const list = [...tracks].sort((a,b) => b.addedAt - a.addedAt).slice(0,5); $('home-song-count').textContent = `${tracks.length} tracks`; renderRows('home-songs', list, 'Your music lives here', 'Add audio files from your device to start building your library.'); }
  function renderPlaylists() { $('playlist-nav').innerHTML = playlists.length ? playlists.map(p => `<button data-playlist="${escapeHtml(p.id)}" class="${view === 'playlist' && activePlaylist === p.id ? 'active' : ''}"><svg class="icon"><use href="#icon-music"/></svg><span>${escapeHtml(p.name)}</span></button>`).join('') : '<p class="muted small">Your playlists appear here.</p>'; }
  function refresh() {
    $('song-count').textContent = tracks.length; renderPlaylists(); renderHome();
    if (['all','favorites','recent'].includes(view)) renderLibrary();
    if (view === 'playlist') renderPlaylist();
    renderNowPlaying();
  }

  function syncPlayControls() {
    const playing = !audio.paused;
    const icon = `<svg class="icon"><use href="#icon-${playing ? 'pause' : 'play'}"/></svg>`;
    $('play').innerHTML = icon;
    $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('screen-play').innerHTML = icon;
    $('screen-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }
  function syncModeControls() {
    $('shuffle').classList.toggle('active', shuffle);
    $('shuffle').setAttribute('aria-pressed', String(shuffle));
    $('screen-shuffle').classList.toggle('active', shuffle);
    $('screen-shuffle').setAttribute('aria-pressed', String(shuffle));
    $('repeat').classList.toggle('active', repeat);
    $('repeat').setAttribute('aria-pressed', String(repeat));
    $('screen-repeat').classList.toggle('active', repeat);
    $('screen-repeat').setAttribute('aria-pressed', String(repeat));
  }
  function renderNowPlaying() {
    const track = currentTrack();
    const artworkTrack = track || { title: 'Your music', cover: null };
    $('player-title').textContent = track?.title || 'Nothing playing';
    $('player-artist').textContent = track?.artist || 'Choose a song to begin';
    $('screen-title').textContent = track?.title || 'Nothing playing';
    $('screen-artist').textContent = track?.artist || 'Choose a song from your library.';
    $('screen-album').textContent = track?.album || '';
    setArtwork($('player-cover'), artworkTrack);
    setArtwork($('screen-cover'), artworkTrack);
    syncPlayControls();
    syncModeControls();
    updatePlayerLike();
  }
  function syncTimeline() {
    const current = formatTime(audio.currentTime);
    const duration = formatTime(audio.duration);
    $('current-time').textContent = current;
    $('screen-current-time').textContent = current;
    $('duration').textContent = duration;
    $('screen-duration').textContent = duration;
    if (!audio.seeking && Number.isFinite(audio.duration) && audio.duration > 0) {
      const progress = (audio.currentTime / audio.duration) * 1000;
      $('seek').value = progress;
      $('screen-seek').value = progress;
    }
  }
  function seekTo(value) {
    if (Number.isFinite(audio.duration)) audio.currentTime = (Number(value) / 1000) * audio.duration;
  }
  function togglePlayback() {
    if (!currentId) {
      if (tracks[0]) playTrack(tracks[0].id);
      else notify('Add some music first.');
    } else if (audio.paused) {
      audio.play().catch(error => { console.error(error); notify('Playback could not start.'); });
    } else audio.pause();
  }
  function toggleShuffle() {
    shuffle = !shuffle;
    syncModeControls();
    notify(shuffle ? 'Shuffle on.' : 'Shuffle off.');
  }
  function toggleRepeat() {
    repeat = !repeat;
    syncModeControls();
    notify(repeat ? 'Repeat current track on.' : 'Repeat off.');
  }

  async function playTrack(id, list = null) {
    const t = tracks.find(x => x.id === id); if (!t) return;
    if (list) queue = [...new Set(list)]; else if (!queue.includes(id)) queue = tracks.map(x => x.id);
    currentId = id;
    let started = false;
    try {
      if (!t.playbackBlob && !browserCanPlay(t)) {
        notify('Preparing audio decoder for this format…');
        await transcodeTrack(t);
      }
      audio.src = urlFor(t);
      try { await audio.play(); }
      catch (nativeError) {
        if (t.playbackBlob) throw nativeError;
        notify('Converting this format for playback…');
        await transcodeTrack(t);
        audio.src = urlFor(t);
        await audio.play();
      }
      started = true;
    } catch (error) {
      console.error(error);
      notify('This audio could not be decoded. The file may be damaged or use an unsupported codec.');
    }
    if (started) {
      t.lastPlayed = Date.now();
      t.plays = (t.plays || 0) + 1;
      await put('tracks', t);
    }
    renderNowPlaying();
    renderQueue();
  }
  function nextTrack() {
    if (!queue.length) queue = tracks.map(t => t.id);
    if (!queue.length) return;
    let index = queue.indexOf(currentId);
    let next;
    if (shuffle) { const choices = queue.filter(id => id !== currentId); next = choices[Math.floor(Math.random() * choices.length)] || currentId; }
    else next = queue[(index + 1) % queue.length];
    if (repeat && !shuffle && index === queue.length - 1) next = currentId;
    playTrack(next, queue);
  }
  function previousTrack() { if (audio.currentTime > 3) { audio.currentTime = 0; return; } const i = queue.indexOf(currentId); playTrack(queue[(i - 1 + queue.length) % queue.length] || currentId, queue); }
  async function toggleFavorite(id) { const t = tracks.find(x => x.id === id); if (!t) return; t.favorite = !t.favorite; await put('tracks', t); refresh(); notify(t.favorite ? 'Added to favorites.' : 'Removed from favorites.'); }
  function updatePlayerLike() {
    const t = currentTrack();
    const liked = !!t?.favorite;
    const icon = liked ? '<svg class="icon"><use href="#icon-heart-filled"/></svg>' : '<svg class="icon"><use href="#icon-heart"/></svg>';
    $('player-like').innerHTML = icon;
    $('player-like').classList.toggle('liked', liked);
    $('player-like').setAttribute('aria-pressed', String(liked));
    $('player-like').setAttribute('aria-label', liked ? 'Remove from favorites' : 'Add to favorites');
    document.querySelectorAll('[data-player-action="like"]').forEach(button => {
      button.innerHTML = icon;
      button.classList.toggle('active', liked);
      button.setAttribute('aria-pressed', String(liked));
      button.setAttribute('aria-label', liked ? 'Remove from favorites' : 'Add to favorites');
      button.disabled = !t;
    });
  }
  function renderQueue() {
    $('queue-list').innerHTML = queue.map(id => tracks.find(t => t.id === id)).filter(Boolean)
      .map(t => `<div class="queue-track" data-play="${escapeHtml(t.id)}">${artworkMarkup(t)}<div class="queue-copy"><b>${escapeHtml(t.title)}</b><small>${escapeHtml(t.artist)}</small></div></div>`).join('')
      || '<p class="muted small">Your queue is empty.</p>';
  }

  async function createPlaylist() { const name = $('playlist-name').value.trim(); if (!name) return notify('Enter a playlist name first.'); const p = { id: makeId(), name, trackIds: [] }; playlists.push(p); await put('playlists', p); $('modal').hidden = true; $('playlist-name').value = ''; refresh(); notify('Playlist created.'); }
  async function addCurrentToPlaylist() { if (!activePlaylist) return; const p = playlists.find(x => x.id === activePlaylist); if (!p) return; const candidates = tracks.filter(t => !p.trackIds.includes(t.id)); if (!candidates.length) return notify('All your songs are already in this playlist.'); p.trackIds.push(candidates[0].id); await put('playlists', p); renderPlaylist(); $('playlist-subtitle').textContent = `${p.trackIds.length} songs in this playlist`; notify(`Added ${candidates[0].title}.`); }

  document.addEventListener('click', async (e) => {
    const playerAction = e.target.closest('[data-player-action]');
    if (playerAction) {
      const action = playerAction.dataset.playerAction;
      if (action === 'play') togglePlayback();
      else if (action === 'next') nextTrack();
      else if (action === 'previous') previousTrack();
      else if (action === 'shuffle') toggleShuffle();
      else if (action === 'repeat') toggleRepeat();
      else if (action === 'like' && currentId) toggleFavorite(currentId);
      else if (action === 'queue') $('queue-panel').classList.toggle('open');
      return;
    }
    const play = e.target.closest('[data-play]'); if (play) { const id = play.dataset.play; const source = view === 'favorites' ? tracks.filter(t => t.favorite) : view === 'recent' ? tracks.filter(t => t.lastPlayed).sort((a,b)=>b.lastPlayed-a.lastPlayed) : view === 'playlist' ? (playlists.find(p=>p.id===activePlaylist)?.trackIds||[]).map(id=>tracks.find(t=>t.id===id)).filter(Boolean) : tracks; playTrack(id, source.map(t=>t.id)); return; }
    const like = e.target.closest('[data-like]'); if (like) { toggleFavorite(like.dataset.like); return; }
    const nav = e.target.closest('[data-view]'); if (nav) { setView(nav.dataset.view); return; }
    const open = e.target.closest('[data-open-view]'); if (open) { setView(open.dataset.openView); return; }
    const pl = e.target.closest('[data-playlist]'); if (pl) { setView('playlist', pl.dataset.playlist); return; }
    if (e.target.closest('[data-add-files]')) $('file-input').click();
  });
  $('upload-trigger').onclick = () => $('file-input').click(); $('hero-add').onclick = $('library-add').onclick = $('empty-add').onclick = () => $('file-input').click();
  $('file-input').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  $('search').addEventListener('input', () => { if (['all','favorites','recent'].includes(view)) renderLibrary(); else if (view === 'home') { const q = $('search').value.trim().toLowerCase(); renderRows('home-songs', tracks.filter(t => `${t.title} ${t.artist}`.toLowerCase().includes(q)).slice(0,8)); } });
  $('sort-select').addEventListener('change', renderLibrary);
  $('create-playlist').onclick = () => { $('modal').hidden = false; $('playlist-name').focus(); };
  $('modal-close').onclick = $('modal-cancel').onclick = () => $('modal').hidden = true; $('modal-create').onclick = createPlaylist; $('playlist-name').addEventListener('keydown', e => { if (e.key === 'Enter') createPlaylist(); if (e.key === 'Escape') $('modal').hidden = true; });
  $('play').onclick = togglePlayback;
  $('next').onclick = nextTrack; $('previous').onclick = previousTrack;
  $('shuffle').onclick = toggleShuffle;
  $('repeat').onclick = toggleRepeat;
  $('player-like').onclick = () => currentId && toggleFavorite(currentId);
  const setVolume = value => {
    audio.volume = Number(value);
    $('volume').value = audio.volume;
    $('screen-volume').value = audio.volume;
  };
  $('volume').oninput = e => setVolume(e.target.value);
  $('screen-volume').oninput = e => setVolume(e.target.value);
  setVolume(.8);
  $('seek').oninput = e => seekTo(e.target.value);
  $('screen-seek').oninput = e => seekTo(e.target.value);
  audio.addEventListener('timeupdate', syncTimeline);
  audio.addEventListener('loadedmetadata', syncTimeline);
  audio.addEventListener('durationchange', syncTimeline);
  audio.addEventListener('play', syncPlayControls);
  audio.addEventListener('pause', syncPlayControls);
  audio.addEventListener('ended', () => { if (repeat) { audio.currentTime = 0; audio.play(); } else if (queue.length > 1) nextTrack(); else $('play').innerHTML = '<svg class="icon"><use href="#icon-play"/></svg>'; });
  $('queue-toggle').onclick = () => $('queue-panel').classList.toggle('open'); $('queue-close').onclick = () => $('queue-panel').classList.remove('open');
  const sidebar = $('sidebar');
  const menuToggle = $('menu-toggle');
  menuToggle.onclick = () => sidebar.classList.toggle('open');
  document.addEventListener('click', event => {
    if (!sidebar.contains(event.target) && !menuToggle.contains(event.target)) {
      sidebar.classList.remove('open');
    }
  });
  $('go-back').onclick = () => history.back(); $('go-forward').onclick = () => history.forward();
  $('playlist-add').onclick = addCurrentToPlaylist;
  $('library-add').onclick = () => $('file-input').click();

  async function init() {
    try {
      db = await openDB();
      tracks = await getAll('tracks');
      playlists = await getAll('playlists');
    }
    catch (e) { console.error(e); notify('Local storage is unavailable in this browser.'); }
    if (db) {
      try { await removeExistingDuplicates(); }
      catch (e) { console.error(e); notify('Some saved tracks could not be checked for duplicates.'); }
    }
    refresh();
    if (db) {
      for (const track of tracks) {
        if (track.metadataLoaded) continue;
        try {
          await extractMetadata(track);
          await put('tracks', track);
          refresh();
        } catch (error) {
          console.error(`Could not save metadata for ${track.name}.`, error);
        }
      }
    }
    if ('storage' in navigator && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  window.addEventListener('beforeunload', () => {
    objectUrls.forEach(url => URL.revokeObjectURL(url));
    coverUrls.forEach(url => URL.revokeObjectURL(url));
  });
  init();
})();
