const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const audio = $('#audio-player');
const state = { tracks: [], playlists: [], currentId: null, queue: [], view: 'home', playlistId: null, query: '', shuffle: false, repeat: false, showVideo: true, history: [], historyIndex: -1 };
let player = audio;
let objectUrl;
let youtube;
const youtubeOrigin = 'https://www.youtube-nocookie.com';
const shuffledTracks = new Set();
const videoExtension = /\.(mp4|webm|mov|m4v|ogv)$/i;
const isMediaFile = file => /^(audio|video)\//.test(file.type) || videoExtension.test(file.name) || /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(file.name);
const isVideoFile = file => file.type.startsWith('video/') || videoExtension.test(file.name);
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('doma-music-library', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('tracks', { keyPath: 'id' });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function storage(mode, operation) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('tracks', mode);
    const request = operation(transaction.objectStore('tracks'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
const saveTrack = track => storage('readwrite', store => store.put(track));
const getTrack = id => state.tracks.find(track => track.id === id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const uid = () => crypto.randomUUID();
function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}
function toast(message) {
  const item = document.createElement('div');
  item.className = 'toast'; item.textContent = message;
  $('#toast-stack').append(item); setTimeout(() => item.remove(), 3600);
}
function modal(title, content) {
  $('#modal').innerHTML = '<div class="modal-head"><h2 id="modal-title">' + title + '</h2><button class="icon-button" data-close-modal aria-label="Закрыть">×</button></div>' + content;
  $('#modal-backdrop').classList.remove('hidden');
  $('#modal').querySelector('input,button')?.focus();
}
function closeModal() {
  $('#modal-backdrop').classList.add('hidden');
}
function actions(label, id) {
  return '<div class="modal-actions"><button class="modal-secondary" data-close-modal>Отмена</button><button class="import-button" id="' + id + '">' + label + '</button></div>';
}
function youtubeId(url) {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let id;
  if (host === 'youtu.be') id = url.pathname.split('/')[1];
  if (['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) {
    id = url.searchParams.get('v') || (/^\/(shorts|embed|live)\//.test(url.pathname) ? url.pathname.split('/')[2] : null);
  }
  return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
}
function importDialog() {
  modal('Добавить музыку', '<p>Загрузи аудио или видео с устройства либо добавь ссылку на YouTube или прямую ссылку на медиафайл.</p><button class="nav-link" id="pick-file">▣ &nbsp; Выбрать файлы</button><label>Ссылка<input id="link-url" type="url" placeholder="https://…"></label><label class="check-label"><input id="link-video" type="checkbox"> Это прямая ссылка на видео</label><label>Название (необязательно)<input id="link-title" placeholder="Название песни"></label><label>Исполнитель (необязательно)<input id="link-artist" placeholder="Исполнитель"></label>' + actions('Добавить ссылку', 'save-link'));
  $('#pick-file').onclick = () => $('#file-input').click();
  $('#save-link').onclick = importLink;
}
async function importLink() {
  let url;
  try { url = new URL($('#link-url').value.trim()); if (!['https:', 'http:'].includes(url.protocol)) throw new Error(); }
  catch { toast('Введи корректную HTTP или HTTPS ссылку.'); return; }
  const videoId = youtubeId(url);
  if (/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(url.hostname) && !videoId) { toast('Вставь ссылку на конкретный ролик YouTube.'); return; }
  const customTitle = $('#link-title').value.trim();
  const customArtist = $('#link-artist').value.trim();
  let filename = url.pathname.split('/').pop() || url.hostname;
  try { filename = decodeURIComponent(filename); } catch { /* Keep the original URL segment. */ }
  const track = { id: uid(), title: customTitle || (videoId ? 'YouTube · ' + videoId : filename), artist: customArtist || url.hostname, source: videoId ? 'youtube' : 'link', url: url.href, videoId, video: !!videoId || videoExtension.test(url.pathname) || $('#link-video').checked, createdAt: Date.now(), favorite: false };
  try { await saveTrack(track); }
  catch { toast('Не удалось сохранить ссылку в браузере.'); return; }
  state.tracks.unshift(track); closeModal(); render(); toast('Ссылка добавлена в библиотеку.');
  if (!videoId) return;
  try {
    const response = await fetch('https://www.youtube.com/oembed?url=' + encodeURIComponent(url.href) + '&format=json');
    if (!response.ok) return;
    const metadata = await response.json();
    if (getTrack(track.id) !== track) return;
    if (!customTitle && track.title === 'YouTube · ' + videoId) track.title = metadata.title || track.title;
    if (!customArtist && track.artist === url.hostname) track.artist = metadata.author_name || track.artist;
    await saveTrack(track); render();
  } catch { /* The track is playable without YouTube metadata. */ }
}
async function readMp3Tags(file) {
  if (!/\.mp3$/i.test(file.name)) return {};
  const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  if (header.length !== 10 || header[0] !== 73 || header[1] !== 68 || header[2] !== 51) return {};
  const version = header[3];
  if (version !== 3 && version !== 4 || header[5] & 0x40) return {};
  const size = (header[6] << 21) | (header[7] << 14) | (header[8] << 7) | header[9];
  if (size > 8 * 1024 * 1024) return {};
  const bytes = new Uint8Array(await file.slice(10, 10 + size).arrayBuffer());
  const tags = {};
  let offset = 0;
  while (offset + 10 <= bytes.length) {
    const frame = new TextDecoder('ascii').decode(bytes.slice(offset, offset + 4));
    const length = version === 4
      ? (bytes[offset + 4] << 21) | (bytes[offset + 5] << 14) | (bytes[offset + 6] << 7) | bytes[offset + 7]
      : (bytes[offset + 4] << 24) | (bytes[offset + 5] << 16) | (bytes[offset + 6] << 8) | bytes[offset + 7];
    if (!length || length < 0 || offset + 10 + length > bytes.length) break;
    if (frame === 'TIT2' || frame === 'TPE1') {
      const data = bytes.slice(offset + 10, offset + 10 + length);
      const encoding = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'][data[0]];
      if (encoding) {
        const value = new TextDecoder(encoding).decode(data.slice(1)).replace(/\x00/g, '').trim();
        tags[frame === 'TIT2' ? 'title' : 'artist'] = value;
      }
    }
    offset += 10 + length;
  }
  return tags;
}
async function addFiles(files) {
  const supported = [...files].filter(isMediaFile);
  if (!supported.length) { toast('Выбери аудио- или видеофайл.'); return; }
  for (const file of supported) {
    const name = file.name.replace(/\.[^.]+$/, '');
    const parts = name.split(' - ');
    const track = { id: uid(), title: parts.length > 1 ? parts.slice(1).join(' - ') : name, artist: parts.length > 1 ? parts[0] : 'Неизвестный исполнитель', source: 'file', blob: file, video: isVideoFile(file), createdAt: Date.now(), favorite: false };
    const tags = await readMp3Tags(file).catch(() => ({}));
    track.title = tags.title || track.title; track.artist = tags.artist || track.artist;
    await saveTrack(track); state.tracks.unshift(track);
  }
  closeModal(); render(); toast('Добавлено файлов: ' + supported.length);
}
function trackMatches() {
  let tracks = [...state.tracks].sort((a, b) => b.createdAt - a.createdAt);
  if (state.view === 'favorites') tracks = tracks.filter(track => track.favorite);
  if (state.view === 'playlist') {
    const playlist = state.playlists.find(item => item.id === state.playlistId);
    tracks = (playlist?.trackIds || []).map(getTrack).filter(Boolean);
  }
  if (state.query) {
    const query = state.query.toLocaleLowerCase();
    tracks = tracks.filter(track => (track.title + ' ' + track.artist).toLocaleLowerCase().includes(query));
  }
  return tracks;
}
function renderTracks() {
  const list = $('#track-list'), tracks = trackMatches();
  if (!tracks.length) {
    list.innerHTML = '<div class="empty-state"><div class="empty-art"><div class="empty-disc"><span>♪</span></div></div><strong>' + (state.query ? 'Ничего не нашлось.' : 'Тут пока тихо.') + '</strong><p>' + (state.query ? 'Попробуй другой запрос.' : 'Добавь музыку из файла или по ссылке.') + '</p>' + (state.query ? '' : '<button class="empty-cta" id="empty-add">＋ Добавить музыку</button>') + '</div>';
    $('#empty-add')?.addEventListener('click', importDialog);
    return;
  }
  list.innerHTML = tracks.map(track => '<article class="track-row ' + (track.id === state.currentId ? 'playing' : '') + '" data-track="' + track.id + '"><div class="track-cover">' + (track.video ? '▣' : '♫') + '</div><div class="track-copy"><strong class="track-title">' + escapeHtml(track.title) + '</strong><span class="track-artist">' + escapeHtml(track.artist) + '</span></div><span class="track-source">' + (track.source === 'file' ? 'Устройство' : track.video ? 'Клип' : 'Ссылка') + '</span><button class="icon-button ' + (track.favorite ? 'selected' : '') + '" data-favorite="' + track.id + '" aria-label="Любимое">' + (track.favorite ? '♥' : '♡') + '</button><button class="icon-button" data-to-playlist="' + track.id + '" aria-label="Добавить в плейлист">＋</button><button class="icon-button" data-menu="' + track.id + '" aria-label="Действия">···</button></article>').join('');
  $$('.track-row', list).forEach(row => row.onclick = event => { if (!event.target.closest('button')) play(row.dataset.track); });
  $$('[data-favorite]', list).forEach(button => button.onclick = () => toggleFavorite(button.dataset.favorite));
  $$('[data-to-playlist]', list).forEach(button => button.onclick = () => choosePlaylist(button.dataset.toPlaylist));
  $$('[data-menu]', list).forEach(button => button.onclick = () => trackMenu(button.dataset.menu));
}
function renderPlaylists() {
  const nav = $('#sidebar-playlists'), cards = $('#playlist-cards');
  nav.innerHTML = state.playlists.map(item => '<button class="nav-link sidebar-playlist" data-open-playlist="' + item.id + '"><span class="nav-icon">♫</span>' + escapeHtml(item.name) + '</button>').join('');
  $$('[data-open-playlist]', nav).forEach(button => button.onclick = () => showPlaylist(button.dataset.openPlaylist));
  cards.replaceChildren(...state.playlists.map(item => {
    const card = document.createElement('button'); card.className = 'playlist-card';
    card.innerHTML = '<span>♫ &nbsp; ПЛЕЙЛИСТ</span><strong>' + escapeHtml(item.name) + '</strong><span>' + item.trackIds.length + ' песен</span>';
    card.onclick = () => showPlaylist(item.id); return card;
  }));
  const create = document.createElement('button'); create.className = 'create-card';
  create.innerHTML = '<span class="create-plus">＋</span><strong>Создать плейлист</strong><span>Собери музыку по-своему</span>';
  create.onclick = createPlaylistDialog; cards.append(create);
}
const headings = { home: 'Недавно добавленные', library: 'Вся музыка', favorites: 'Любимое', playlists: 'Твои плейлисты' };
function render() {
  let title = headings[state.view] || state.playlists.find(item => item.id === state.playlistId)?.name || 'Плейлист';
  $('#library-heading').innerHTML = escapeHtml(title) + ' <span class="heading-dot">.</span>';
  $('#hero').classList.toggle('hidden', state.view !== 'home');
  $('.quick-import-strip').classList.toggle('hidden', state.view !== 'home');
  $('#playlist-section').classList.toggle('hidden', state.view !== 'home' && state.view !== 'playlists');
  $('#recent-section').classList.toggle('hidden', state.view === 'playlists');
  $$('[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === state.view));
  renderTracks(); renderPlaylists();
  $('#nav-count').textContent = state.tracks.length;
  $('#storage-label').textContent = state.tracks.length ? state.tracks.length + (state.tracks.length === 1 ? ' песня в библиотеке' : ' песен в библиотеке') : 'Начни с первой песни';
  const current = getTrack(state.currentId);
  $('#now-title').textContent = current?.title || 'Выбери свою песню';
  $('#now-artist').textContent = current?.artist || 'Тут зазвучит твоя музыка';
  $('#favorite-now').textContent = current?.favorite ? '♥' : '♡';
  $('#favorite-now').classList.toggle('selected', !!current?.favorite);
}
function switchView(view) {
  navigate(view, null);
}
function navigate(view, playlistId, record = true) {
  if (record) {
    state.history = state.history.slice(0, state.historyIndex + 1);
    state.history.push({ view, playlistId });
    state.historyIndex = state.history.length - 1;
  }
  state.view = view; state.playlistId = playlistId; state.query = ''; $('#search-input').value = '';
  render(); $('#content-scroll').scrollTo({ top: 0, behavior: 'smooth' }); $('#sidebar').classList.remove('open');
  $('#go-back').disabled = state.historyIndex <= 0;
  $('#go-forward').disabled = state.historyIndex >= state.history.length - 1;
}
function showPlaylist(playlistId) {
  navigate('playlist', playlistId);
}
function createPlaylistDialog() {
  modal('Новый плейлист', '<p>Собери песни для любого настроения.</p><label>Название<input id="playlist-name" maxlength="48" placeholder="Например, тихое утро"></label>' + actions('Создать плейлист', 'save-playlist'));
  $('#save-playlist').onclick = createPlaylist;
}
function persistPlaylists() { localStorage.setItem('doma-playlists', JSON.stringify(state.playlists)); }
function createPlaylist() {
  const name = $('#playlist-name').value.trim(); if (!name) { $('#playlist-name').focus(); return; }
  state.playlists.push({ id: uid(), name, trackIds: [], createdAt: Date.now() }); persistPlaylists(); closeModal(); render(); toast('Плейлист создан.');
}
function choosePlaylist(trackId) {
  if (!state.playlists.length) { toast('Сначала создай плейлист.'); createPlaylistDialog(); return; }
  const options = state.playlists.map(item => '<button class="nav-link" data-choose="' + item.id + '">♫ &nbsp; ' + escapeHtml(item.name) + '</button>').join('');
  modal('Добавить в плейлист', options);
  $$('[data-choose]').forEach(button => button.onclick = () => {
    const playlist = state.playlists.find(item => item.id === button.dataset.choose);
    if (!playlist.trackIds.includes(trackId)) playlist.trackIds.push(trackId);
    persistPlaylists(); closeModal(); render(); toast('Песня добавлена.');
  });
}
async function toggleFavorite(trackId) {
  const track = getTrack(trackId); if (!track) return;
  track.favorite = !track.favorite; await saveTrack(track); render();
}
function trackMenu(trackId) {
  modal('Действия с песней', '<button class="nav-link" id="menu-playlist">＋ &nbsp; Добавить в плейлист</button><button class="nav-link" id="menu-rename">✎ &nbsp; Изменить название</button><button class="nav-link" id="menu-delete">⌫ &nbsp; Удалить из библиотеки</button>');
  $('#menu-playlist').onclick = () => { closeModal(); choosePlaylist(trackId); };
  $('#menu-rename').onclick = () => {
    const track = getTrack(trackId);
    modal('Изменить песню', '<label>Название<input id="rename-title" value="' + escapeHtml(track.title) + '"></label><label>Исполнитель<input id="rename-artist" value="' + escapeHtml(track.artist) + '"></label>' + actions('Сохранить', 'save-rename'));
    $('#save-rename').onclick = async () => {
      track.title = $('#rename-title').value.trim() || track.title;
      track.artist = $('#rename-artist').value.trim() || track.artist;
      await saveTrack(track); closeModal(); render();
    };
  };
  $('#menu-delete').onclick = async () => {
    await storage('readwrite', store => store.delete(trackId));
    state.tracks = state.tracks.filter(track => track.id !== trackId);
    state.playlists.forEach(item => item.trackIds = item.trackIds.filter(id => id !== trackId)); persistPlaylists();
    if (state.currentId === trackId) {
      state.currentId = null;
      clearPlayer();
    }
    closeModal(); render(); toast('Песня удалена из библиотеки.');
  };
}
function sendYouTubeCommand(func, args = []) {
  youtube?.iframe.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), youtubeOrigin);
}
function setYouTubePlaying(playing) {
  youtube.playing = playing;
  $('#play-btn').textContent = playing ? '❚❚' : '▶';
}
function loadYouTube(track) {
  const iframe = document.createElement('iframe');
  iframe.src = youtubeOrigin + '/embed/' + encodeURIComponent(track.videoId) + '?autoplay=1&rel=0&playsinline=1&enablejsapi=1&origin=' + encodeURIComponent(location.origin);
  iframe.title = track.title;
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
  iframe.allowFullscreen = true;
  youtube = { iframe, playing: true, duration: 0, currentTime: 0, playerState: null };
  iframe.onload = () => {
    if (youtube?.iframe !== iframe) return;
    iframe.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 'doma-player' }), youtubeOrigin);
    for (const event of ['onReady', 'onStateChange', 'onError', 'onAutoplayBlocked']) {
      sendYouTubeCommand('addEventListener', [event]);
    }
    sendYouTubeCommand('setVolume', [Number($('#volume-slider').value) * 100]);
  };
  $('#video-frame-wrap').append(iframe);
  setYouTubePlaying(true);
}
function handleYouTubeMessage(event) {
  if (!youtube || event.origin !== youtubeOrigin || event.source !== youtube.iframe.contentWindow) return;
  let message;
  try { message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; }
  catch { return; }
  if (message?.event === 'onReady' || message?.event === 'initialDelivery') {
    sendYouTubeCommand('setVolume', [Number($('#volume-slider').value) * 100]);
  }
  if (message?.event === 'onError' || message?.event === 'onAutoplayBlocked') setYouTubePlaying(false);
  const info = message?.info;
  if (Number.isFinite(info?.currentTime)) youtube.currentTime = info.currentTime;
  if (Number.isFinite(info?.duration)) youtube.duration = info.duration;
  updateTimeline();
  const playerState = message?.event === 'onStateChange' ? info : info?.playerState;
  if (!Number.isInteger(playerState) || playerState === youtube.playerState) return;
  youtube.playerState = playerState;
  if (playerState === 1 || playerState === 2) setYouTubePlaying(playerState === 1);
  if (playerState !== 0) return;
  setYouTubePlaying(false);
  if (state.repeat) {
    sendYouTubeCommand('seekTo', [0, true]);
    sendYouTubeCommand('playVideo');
  } else playNext();
}
function currentQueue() {
  return state.queue.length ? state.queue.map(getTrack).filter(Boolean) : trackMatches();
}
function updateTimeline() {
  const { currentTime, duration } = youtube || player;
  const seek = $('#seek-bar');
  seek.disabled = !Number.isFinite(duration) || duration <= 0;
  seek.value = seek.disabled ? 0 : currentTime / duration * 100;
  $('#current-time').textContent = formatTime(currentTime);
  $('#duration').textContent = formatTime(duration);
}
function updateVideoVisibility() {
  const hasVideo = Boolean(youtube) || player !== audio;
  const dock = $('#video-dock');
  dock.classList.toggle('hidden', !hasVideo || (!state.showVideo && !youtube));
  dock.classList.toggle('audio-only-dock', Boolean(youtube) && !state.showVideo);
  $('#video-toggle').disabled = !hasVideo;
}
function clearPlayer() {
  player.pause();
  player.removeAttribute('src');
  player.load();
  youtube = undefined;
  $('#video-frame-wrap').replaceChildren();
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = undefined;
  player = audio;
  updateVideoVisibility();
  updateTimeline();
  $('#play-btn').textContent = '▶';
}
function bindPlayer(media) {
  const whenActive = callback => () => { if (player === media && media.hasAttribute('src')) callback(); };
  media.ontimeupdate = media.ondurationchange = whenActive(updateTimeline);
  media.onplay = whenActive(() => $('#play-btn').textContent = '❚❚');
  media.onpause = whenActive(() => $('#play-btn').textContent = '▶');
  media.onended = whenActive(() => {
    $('#play-btn').textContent = '▶';
    if (state.repeat) { media.currentTime = 0; startPlayer(); }
    else playNext();
  });
}
function startPlayer() {
  const media = player;
  const source = media.src;
  media.play().catch(error => {
    if (error.name !== 'AbortError' && player === media && media.src === source) {
      toast('Не удалось воспроизвести медиа. Проверь ссылку, формат файла или доступ к источнику.');
    }
  });
}
function play(trackId) {
  const track = getTrack(trackId); if (!track) return;
  if (state.currentId !== track.id) {
    clearPlayer();
    state.currentId = track.id;
    if (track.video) $('#video-dock-title').textContent = track.title;
    if (track.source === 'youtube') loadYouTube(track);
    else {
      if (track.video) {
        player = document.createElement('video');
        player.playsInline = true;
        bindPlayer(player);
        $('#video-frame-wrap').append(player);
      }
      if (track.source === 'file') objectUrl = URL.createObjectURL(track.blob);
      player.volume = Number($('#volume-slider').value);
      player.src = objectUrl || track.url;
    }
    updateVideoVisibility();
  }
  if (state.shuffle) shuffledTracks.add(track.id);
  if (youtube) {
    if (youtube.playerState === 0) sendYouTubeCommand('seekTo', [0, true]);
    sendYouTubeCommand('playVideo');
    setYouTubePlaying(true);
  } else {
    if (player.ended) player.currentTime = 0;
    startPlayer();
  }
  render();
}
function playNext(direction = 1) {
  const queue = currentQueue();
  if (!queue.length) return;
  if (state.shuffle && direction > 0 && queue.length > 1) {
    const alternatives = queue.filter(track => track.id !== state.currentId);
    let remaining = alternatives.filter(track => !shuffledTracks.has(track.id));
    if (!remaining.length) {
      shuffledTracks.clear();
      remaining = alternatives;
    }
    play(remaining[Math.floor(Math.random() * remaining.length)].id);
    return;
  }
  const current = queue.findIndex(track => track.id === state.currentId);
  const nextIndex = current < 0 ? 0 : current + direction;
  if (queue[nextIndex]) play(queue[nextIndex].id);
}
function playPause() {
  const track = getTrack(state.currentId);
  if (!track) { playNext(); return; }
  if (youtube?.playing) {
    sendYouTubeCommand('pauseVideo');
    setYouTubePlaying(false);
    return;
  }
  if (youtube || player.paused || player.ended) play(track.id);
  else player.pause();
}
function queueDialog() {
  const queue = currentQueue();
  const items = queue.map(track => '<button class="nav-link" data-queue-track="' + track.id + '">' + (track.id === state.currentId ? '▶' : '♫') + ' &nbsp; ' + escapeHtml(track.title) + '</button>').join('');
  modal('Очередь воспроизведения', items || '<p>Добавь музыку в библиотеку, чтобы включить очередь.</p>');
  $$('[data-queue-track]').forEach(button => button.onclick = () => { closeModal(); play(button.dataset.queueTrack); });
}
function applySettings(settings) {
  document.body.dataset.theme = settings.theme || 'dark';
  document.body.dataset.compact = String(!!settings.compact);
  state.showVideo = settings.showVideo !== false;
  $('#volume-slider').value = settings.volume ?? .7; player.volume = Number($('#volume-slider').value);
  if (youtube) sendYouTubeCommand('setVolume', [player.volume * 100]);
  updateVideoVisibility();
}
function readSettings() { try { return JSON.parse(localStorage.getItem('doma-settings') || '{}'); } catch { return {}; } }
function saveSettings(settings) { localStorage.setItem('doma-settings', JSON.stringify(settings)); applySettings(settings); }
function settingsDialog() {
  const settings = readSettings();
  const theme = settings.theme || 'dark';
  modal('Настройки', '<span class="section-kicker">ОФОРМЛЕНИЕ</span><div class="theme-options"><button data-theme-choice="dark" class="' + (theme === 'dark' ? 'selected' : '') + '">Ночная</button><button data-theme-choice="light" class="' + (theme === 'light' ? 'selected' : '') + '">Светлая</button><button data-theme-choice="violet" class="' + (theme === 'violet' ? 'selected' : '') + '">Фиолетовая</button><button data-theme-choice="mint" class="' + (theme === 'mint' ? 'selected' : '') + '">Мятная</button></div><label class="check-label"><input id="compact-setting" type="checkbox" ' + (settings.compact ? 'checked' : '') + '> Компактный список песен</label><label class="check-label"><input id="video-setting" type="checkbox" ' + (settings.showVideo !== false ? 'checked' : '') + '> Показывать клипы при воспроизведении</label><div class="modal-actions"><button class="modal-secondary" data-close-modal>Готово</button></div>');
  $$('[data-theme-choice]').forEach(button => button.onclick = () => {
    $$('.theme-options button').forEach(option => option.classList.toggle('selected', option === button));
    saveSettings({ ...readSettings(), theme: button.dataset.themeChoice });
  });
  $('#compact-setting').onchange = event => saveSettings({ ...readSettings(), compact: event.target.checked });
  $('#video-setting').onchange = event => {
    saveSettings({ ...readSettings(), showVideo: event.target.checked });
  };
}
function bind() {
  bindPlayer(audio);
  window.addEventListener('message', handleYouTubeMessage);
  $('#import-button').onclick = importDialog;
  ['hero-import', 'empty-import', 'quick-file'].forEach(id => { const button = $('#' + id); if (button) button.onclick = () => $('#file-input').click(); });
  ['hero-link', 'quick-link'].forEach(id => $('#' + id).onclick = importDialog);
  $('#file-input').onchange = event => { addFiles(event.target.files); event.target.value = ''; };
  $('#new-playlist').onclick = createPlaylistDialog; $('#new-playlist-bottom').onclick = createPlaylistDialog;
  $('#create-card').onclick = createPlaylistDialog;
  $$('#open-settings, #open-settings-top').forEach(button => button.onclick = settingsDialog);
  $$('[data-view]').forEach(button => button.onclick = () => switchView(button.dataset.view));
  $('#go-back').onclick = () => {
    if (state.historyIndex <= 0) return;
    const entry = state.history[--state.historyIndex]; navigate(entry.view, entry.playlistId, false);
  };
  $('#go-forward').onclick = () => {
    if (state.historyIndex >= state.history.length - 1) return;
    const entry = state.history[++state.historyIndex]; navigate(entry.view, entry.playlistId, false);
  };
  $('#queue-toggle').onclick = queueDialog;
  $('#search-input').oninput = event => { state.query = event.target.value.trim(); renderTracks(); };
  $('#play-btn').onclick = playPause; $('#next-btn').onclick = () => playNext(1); $('#previous-btn').onclick = () => playNext(-1);
  for (const [mode, label] of [['shuffle', 'Случайный порядок'], ['repeat', 'Повтор текущего трека']]) {
    const button = $('#' + mode + '-btn');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', 'false');
    button.onclick = () => {
      state[mode] = !state[mode];
      button.classList.toggle('selected', state[mode]);
      button.setAttribute('aria-pressed', String(state[mode]));
      if (mode === 'shuffle') {
        shuffledTracks.clear();
        if (state.currentId) shuffledTracks.add(state.currentId);
      }
    };
  }
  $('#favorite-now').onclick = () => state.currentId && toggleFavorite(state.currentId);
  $('#seek-bar').oninput = event => {
    if (event.target.disabled) return;
    const position = (youtube || player).duration * Number(event.target.value) / 100;
    if (youtube) sendYouTubeCommand('seekTo', [position, true]);
    else player.currentTime = position;
  };
  $('#volume-slider').oninput = event => saveSettings({ ...readSettings(), volume: Number(event.target.value) });
  $('#close-video').onclick = () => $('#video-toggle').click();
  $('#video-toggle').onclick = () => saveSettings({ ...readSettings(), showVideo: !state.showVideo });
  $('#mobile-menu').onclick = () => $('#sidebar').classList.toggle('open');
  $('#modal-backdrop').onclick = event => { if (event.target === event.currentTarget || event.target.closest('[data-close-modal]')) closeModal(); };
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); $('#search-input').focus(); }
    if (event.key === 'Escape') { closeModal(); $('#sidebar').classList.remove('open'); }
    if (event.code === 'Space' && $('#modal-backdrop').classList.contains('hidden') && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement.tagName)) { event.preventDefault(); playPause(); }
  });
}
async function init() {
  bind(); applySettings(readSettings()); updateTimeline();
  navigate('home', null);
  try { state.tracks = await storage('readonly', store => store.getAll()); }
  catch { toast('Хранилище браузера недоступно. Открой приложение через локальный сервер.'); }
  try { state.playlists = JSON.parse(localStorage.getItem('doma-playlists') || '[]'); if (!Array.isArray(state.playlists)) state.playlists = []; }
  catch { state.playlists = []; }
  render();
}
init();
