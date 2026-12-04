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
  const urlFor = (track) => { if (!objectUrls.has(track.id)) objectUrls.set(track.id, URL.createObjectURL(track.blob)); return objectUrls.get(track.id); };
  const currentTrack = () => tracks.find(t => t.id === currentId);
  const trackName = (file) => file.name.replace(/\.[^.]+$/, '');
  const parseTrack = (file) => ({ id: makeId(), title: trackName(file), artist: 'Unknown artist', album: 'Local files', name: file.name, type: file.type, size: file.size, addedAt: Date.now(), plays: 0, lastPlayed: 0, favorite: false, blob: file });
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
    const accepted = [...files].filter(f => f.type.startsWith('audio/') || /\.(mp3|flac|wav|aac|m4a|ogg|opus)$/i.test(f.name));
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
    }
    $('sidebar').classList.remove('open');
  }

  function songRow(t, index, context = 'library') {
    return `<div class="song-row" data-track="${escapeHtml(t.id)}"><div class="song-main" data-play="${escapeHtml(t.id)}"><div class="song-cover">♫</div><div><span class="song-title">${escapeHtml(t.title)}</span><span class="song-artist">${escapeHtml(t.artist)}</span></div></div><div class="song-album">${escapeHtml(t.album || 'Local files')}</div><span class="song-duration" data-duration="${escapeHtml(t.id)}">—:—</span><div class="song-actions"><button class="mini-action ${t.favorite ? 'liked' : ''}" data-like="${escapeHtml(t.id)}" aria-label="Toggle favorite">${t.favorite ? '♥' : '♡'}</button></div></div>`;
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
  function renderPlaylists() { $('playlist-nav').innerHTML = playlists.length ? playlists.map(p => `<button data-playlist="${escapeHtml(p.id)}" class="${view === 'playlist' && activePlaylist === p.id ? 'active' : ''}">♫ &nbsp;${escapeHtml(p.name)}</button>`).join('') : '<p class="muted small">Your playlists appear here.</p>'; }
  function refresh() { $('song-count').textContent = tracks.length; renderPlaylists(); renderHome(); if (['all','favorites','recent'].includes(view)) renderLibrary(); if (view === 'playlist') renderPlaylist(); updatePlayerLike(); }

  async function playTrack(id, list = null) {
    const t = tracks.find(x => x.id === id); if (!t) return;
    if (list) queue = [...new Set(list)]; else if (!queue.includes(id)) queue = tracks.map(x => x.id);
    currentId = id; audio.src = urlFor(t);
    try { await audio.play(); } catch (e) { notify('Playback could not start. Try another audio format.'); }
    t.lastPlayed = Date.now(); t.plays = (t.plays || 0) + 1; await put('tracks', t);
    $('player-title').textContent = t.title; $('player-artist').textContent = t.artist; $('player-cover').textContent = '♫'; $('play').textContent = audio.paused ? '▶' : 'Ⅱ'; updatePlayerLike(); renderQueue();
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
  function updatePlayerLike() { const t = currentTrack(); $('player-like').textContent = t?.favorite ? '♥' : '♡'; $('player-like').classList.toggle('liked', !!t?.favorite); }
  function renderQueue() { $('queue-list').innerHTML = queue.map(id => tracks.find(t => t.id === id)).filter(Boolean).map(t => `<div class="queue-track" data-play="${escapeHtml(t.id)}"><div class="song-cover">♫</div><div><b>${escapeHtml(t.title)}</b><small>${escapeHtml(t.artist)}</small></div></div>`).join('') || '<p class="muted small">Your queue is empty.</p>'; }

  async function createPlaylist() { const name = $('playlist-name').value.trim(); if (!name) return notify('Enter a playlist name first.'); const p = { id: makeId(), name, trackIds: [] }; playlists.push(p); await put('playlists', p); $('modal').hidden = true; $('playlist-name').value = ''; refresh(); notify('Playlist created.'); }
  async function addCurrentToPlaylist() { if (!activePlaylist) return; const p = playlists.find(x => x.id === activePlaylist); if (!p) return; const candidates = tracks.filter(t => !p.trackIds.includes(t.id)); if (!candidates.length) return notify('All your songs are already in this playlist.'); p.trackIds.push(candidates[0].id); await put('playlists', p); renderPlaylist(); $('playlist-subtitle').textContent = `${p.trackIds.length} songs in this playlist`; notify(`Added ${candidates[0].title}.`); }

  document.addEventListener('click', async (e) => {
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
  $('play').onclick = () => { if (!currentId) { if (tracks[0]) playTrack(tracks[0].id); else notify('Add some music first.'); } else if (audio.paused) audio.play(); else audio.pause(); };
  $('next').onclick = nextTrack; $('previous').onclick = previousTrack;
  $('shuffle').onclick = () => { shuffle = !shuffle; $('shuffle').classList.toggle('active', shuffle); notify(shuffle ? 'Shuffle on.' : 'Shuffle off.'); };
  $('repeat').onclick = () => { repeat = !repeat; $('repeat').classList.toggle('active', repeat); notify(repeat ? 'Repeat current track on.' : 'Repeat off.'); };
  $('player-like').onclick = () => currentId && toggleFavorite(currentId);
  $('volume').oninput = e => audio.volume = Number(e.target.value); audio.volume = .8;
  $('seek').oninput = e => { if (Number.isFinite(audio.duration)) audio.currentTime = (Number(e.target.value) / 1000) * audio.duration; };
  audio.addEventListener('timeupdate', () => { $('current-time').textContent = formatTime(audio.currentTime); $('duration').textContent = formatTime(audio.duration); if (!audio.seeking && Number.isFinite(audio.duration)) $('seek').value = (audio.currentTime / audio.duration) * 1000; });
  audio.addEventListener('play', () => $('play').textContent = 'Ⅱ'); audio.addEventListener('pause', () => $('play').textContent = '▶'); audio.addEventListener('ended', () => { if (repeat) { audio.currentTime = 0; audio.play(); } else if (queue.length > 1) nextTrack(); else $('play').textContent = '▶'; });
  $('queue-toggle').onclick = () => $('queue-panel').classList.toggle('open'); $('queue-close').onclick = () => $('queue-panel').classList.remove('open');
  $('menu-toggle').onclick = () => $('sidebar').classList.toggle('open');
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
    if ('storage' in navigator && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  window.addEventListener('beforeunload', () => objectUrls.forEach(url => URL.revokeObjectURL(url)));
  init();
})();
