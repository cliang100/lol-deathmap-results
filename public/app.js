import { gameToCanvas, intensityToColor } from './canvasMath.js';
import { timeAgo } from './timeAgo.js';
import { computeDeathStats } from './deathStats.js';
import { topZoneInsight } from './insight.js';
import { computeMatchStats, computeDeathTiming, deathPhase } from './matchStats.js';

const searchBtn = document.getElementById('searchBtn');
const riotIdInput = document.getElementById('riotId');
const regionSelect = document.getElementById('region');
const refreshBtn = document.getElementById('refreshBtn');
const refreshMsg = document.getElementById('refreshMsg');
const refreshWrap = document.querySelector('.refresh-wrap');
const historyDropdown = document.getElementById('historyDropdown');
const canvas = document.getElementById('heatmapCanvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
let lastDeaths = []
let lastMatches = [];
let selectedMatchId = null;
let currentMode = '3d';
let currentPhase = 'all';

const PAGE_SIZE = 10;
let nextStart = 0;
let hasMore = false;
let failedGames = 0;
let searchSeq = 0;
let historySeq = 0;
let loadingMore = false;
let currentSearch = null;
let lastUpdatedAt = null;
let refreshing = false;
let refreshTimer = null;

function formatDuration(seconds) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
}


function renderHeatmap(deaths) {
    ctx.clearRect(0, 0, canvas.width, canvas.height); // wipe any dots from a previous search
    ctx.globalCompositeOperation = 'lighter';

    for (const death of deaths) {
        const { canvasX, canvasY } = gameToCanvas(death.x, death.y);

        const RADIUS = 20;
        const gradient = ctx.createRadialGradient(canvasX, canvasY, 0, canvasX, canvasY, RADIUS);
        gradient.addColorStop(0, 'rgba(255,255,255,0.4)');
        gradient.addColorStop(1, 'rgba(0,0,0,0)');

        ctx.fillStyle = gradient;
        ctx.fillRect(canvasX - RADIUS, canvasY - RADIUS, RADIUS * 2, RADIUS * 2);
    }

    ctx.globalCompositeOperation = 'source-over';
    
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = imageData.data;

    for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3];

        if (alpha === 0) continue;

        const [r, g, b] = intensityToColor(alpha);
        pixels[i] = r;
        pixels[i + 1] = g;
        pixels[i + 2] = b;
        pixels[i + 3] = Math.min(255, alpha * 1.5); // a lone death was too faint on the dimmed map
    }

    ctx.putImageData(imageData, 0, 0);
}


// TODO: Revisit what data dots should surface - currently just time + killer.
// Consider: per-game grouping/filtering (like u.gg's match-by-match breakdown),
// possibly alongside the map rather than only via tooltip. May need a UI rework,
// not just a styling pass.
function renderDots(deaths, hoveredDeath = null) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (const death of deaths) {
        const { canvasX, canvasY } = gameToCanvas(death.x, death.y);
        const isHovered = death === hoveredDeath;

        ctx.beginPath();
        ctx.arc(canvasX, canvasY, isHovered ? 8 : 5, 0, Math.PI * 2);

        if (isHovered) {
            ctx.shadowColor = '#E8B34C';
            ctx.shadowBlur = 12;
            ctx.fillStyle = '#F5D48A';
        } else {
            ctx.shadowBlur = 0;
            ctx.fillStyle = 'rgba(207, 201, 188, 0.85)';
        }

        ctx.strokeStyle = '#12100D';
        ctx.lineWidth = 1.5;
        ctx.fill();
        ctx.stroke();
    }

    ctx.shadowBlur = 0;
}

let ddVersion = null;
async function getDdVersion() {
    if (!ddVersion) {
        const res = await fetch('https://ddragon.leagueoflegends.com/api/versions.json');
        ddVersion = (await res.json())[0];
    }
    return ddVersion;
}

let champNames = {};
async function loadChampNames() {
    if (Object.keys(champNames).length > 0) return;
    try {
        const v = await getDdVersion();
        const res = await fetch(`https://ddragon.leagueoflegends.com/cdn/${v}/data/en_US/champion.json`);
        const data = await res.json();
        const map = {};
        for (const id of Object.keys(data.data)) {
            map[id] = data.data[id].name;
        }
        champNames = map;
    } catch {
        // keep any existing map so a failed refresh doesn't wipe cached names
    }
}

function displayName(id) {
    return champNames[id] || id;
}

async function renderProfile(profile) {
    document.getElementById('summonerName').textContent = `${profile.name}#${profile.tag}`;
    document.getElementById('summonerLevel').textContent = `Level ${profile.level}`;

    const rankRow = document.getElementById('summonerRank');
    rankRow.innerHTML = '';
    const rankText = document.createElement('span');
    const r = profile.rank;
    if (r) {
        const tier = r.tier.toLowerCase();
        const emblem = document.createElement('img');
        emblem.className = 'rank-emblem';
        emblem.alt = r.tier;
        emblem.src = tier === 'emerald' ? '/ranks/emerald.svg' : `/ranks/${tier}.png`;
        hideOnError(emblem);
        rankRow.appendChild(emblem);
        rankText.textContent = `${tier[0].toUpperCase()}${tier.slice(1)} ${r.division} · ${r.lp} LP · ${r.wins}W ${r.losses}L`;
    } else {
        rankText.textContent = 'Unranked';
    }
    rankRow.appendChild(rankText);

    const v = await getDdVersion();
    document.getElementById('summonerIcon').src =
        `https://ddragon.leagueoflegends.com/cdn/${v}/img/profileicon/${profile.iconId}.png`;
}

function renderSearchResults({ profile, matches, deaths }) {
    const regionSelect = document.getElementById('region');
    document.getElementById('summonerRegion').textContent =
        regionSelect.options[regionSelect.selectedIndex].text;
    renderProfile(profile);

    lastDeaths = deaths;
    lastMatches = matches || [];
    selectedMatchId = null;
    renderMatchHistory();
    renderSelection();
}

function hideOnError(img) {
    img.addEventListener('error', () => img.remove());
}

const HISTORY_KEY = 'lolDeathmapHistory';
const HISTORY_MAX = 8;

function loadHistory() {
    try {
        const raw = localStorage.getItem(HISTORY_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveHistoryEntries(entries) {
    try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(entries));
    } catch {
        // storage unavailable; history just won't persist
    }
}

function saveHistoryEntry(entry) {
    const entries = loadHistory();
    const key = e => `${e.name}#${e.tag} (${e.region})`.toLowerCase();
    const filtered = entries.filter(e => key(e) !== key(entry));
    filtered.unshift(entry);
    saveHistoryEntries(filtered.slice(0, HISTORY_MAX));
}

function removeHistoryEntry(entry) {
    const key = e => `${e.name}#${e.tag} (${e.region})`.toLowerCase();
    saveHistoryEntries(loadHistory().filter(e => key(e) !== key(entry)));
}

async function renderHistoryDropdown() {
    const seq = ++historySeq;
    const query = riotIdInput.value.trim().toLowerCase();
    const entries = loadHistory().filter(e =>
        !query || `${e.name}#${e.tag}`.toLowerCase().includes(query)
    );
    historyDropdown.innerHTML = '';
    if (entries.length === 0) {
        historyDropdown.hidden = true;
        return;
    }
    historyDropdown.hidden = false;
    const v = await getDdVersion();
    if (seq !== historySeq) return;
    for (const entry of entries) {
        const row = document.createElement('div');
        row.className = 'history-entry';

        const icon = document.createElement('img');
        icon.alt = `${entry.name}#${entry.tag}`;
        icon.src = `https://ddragon.leagueoflegends.com/cdn/${v}/img/profileicon/${entry.iconId}.png`;
        hideOnError(icon);
        row.appendChild(icon);

        const name = document.createElement('button');
        name.type = 'button';
        name.className = 'history-name';
        name.textContent = `${entry.name}#${entry.tag}`;
        row.appendChild(name);

        const regionLabel = document.createElement('span');
        regionLabel.className = 'history-region';
        const regionOption = Array.from(regionSelect.options).find(o => o.value === entry.region);
        regionLabel.textContent = regionOption ? regionOption.text : entry.region.toUpperCase();
        row.appendChild(regionLabel);

        const removeBtn = document.createElement('button');
        removeBtn.className = 'history-remove';
        removeBtn.textContent = '✕';
        removeBtn.setAttribute('aria-label', `Remove ${entry.name}#${entry.tag}`);
        removeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            removeHistoryEntry(entry);
            renderHistoryDropdown();
        });
        row.appendChild(removeBtn);

        row.addEventListener('click', () => {
            riotIdInput.value = `${entry.name}#${entry.tag}`;
            regionSelect.value = entry.region;
            historyDropdown.hidden = true;
            performSearch(entry.name, entry.tag, entry.region);
        });
        historyDropdown.appendChild(row);
    }
}

function hideHistoryDropdown() {
    historyDropdown.hidden = true;
}

function queueName(queueId) {
    switch (queueId) {
        case 420: return 'Ranked Solo';
        case 440: return 'Ranked Flex';
        case 400: return 'Normal Draft';
        case 430: return 'Normal Blind';
        case 480: return 'Swiftplay';
        case 490: return 'Quickplay';
        case 0: return 'Custom';
        default: return 'Other';
    }
}

function makeSelectable(row, matchId) {
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-pressed', String(selectedMatchId === matchId));
    row.addEventListener('click', () => selectMatch(matchId));
    row.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        selectMatch(matchId);
    });
}

async function renderMatchHistory() {
    // fetch before clearing so overlapping renders can't append duplicate rows
    const v = await getDdVersion();
    if (!currentSearch) return;

    const listEl = document.getElementById('matchHistory');
    const hadRowFocus = document.activeElement?.closest('#matchHistory .match-row');
    listEl.innerHTML = '';

    const allRow = document.createElement('div');
    allRow.className = 'match-row match-all' + (selectedMatchId === null ? ' selected' : '');
    allRow.textContent = 'All games';
    makeSelectable(allRow, null);
    listEl.appendChild(allRow);

    for (const match of lastMatches) {
        const row = document.createElement('div');
        row.className = 'match-row' + (match.win ? ' win' : ' loss') +
            (selectedMatchId === match.matchId ? ' selected' : '');
        makeSelectable(row, match.matchId);

        const champIcon = document.createElement('img');
        champIcon.className = 'match-champ-icon';
        champIcon.alt = match.championName;
        champIcon.src = `https://ddragon.leagueoflegends.com/cdn/${v}/img/champion/${match.championName}.png`;
        hideOnError(champIcon);

        const body = document.createElement('div');
        body.className = 'match-body';

        const line1 = document.createElement('div');
        line1.className = 'match-line1';
        line1.appendChild(champIcon);
        const champName = document.createElement('span');
        champName.className = 'match-champ-name';
        champName.textContent = displayName(match.championName);
        line1.appendChild(champName);
        const result = document.createElement('span');
        result.textContent = match.win ? 'Win' : 'Loss';
        result.className = match.win ? 'match-win' : 'match-loss';
        line1.appendChild(result);
        const side = document.createElement('span');
        side.textContent = match.teamId === 100 ? 'Blue side' : 'Red side';
        side.className = match.teamId === 100 ? 'match-side-blue' : 'match-side-red';
        line1.appendChild(side);
        body.appendChild(line1);

        const line2 = document.createElement('div');
        line2.className = 'match-line2';
        const queue = document.createElement('span');
        queue.className = 'match-queue';
        queue.textContent = queueName(match.queueId);
        line2.appendChild(queue);
        const kda = (match.kills + match.assists) / Math.max(1, match.deaths);
        const stats = document.createElement('span');
        stats.textContent =
            `${match.kills}/${match.deaths}/${match.assists} (${kda.toFixed(2)} KDA) · ${match.cs} CS · ${formatDuration(match.gameDuration)}`;
        line2.appendChild(stats);
        body.appendChild(line2);

        const line3 = document.createElement('div');
        line3.className = 'match-items';
        match.items.forEach((id, i) => {
            if (!id) return;
            const itemIcon = document.createElement('img');
            itemIcon.className = 'match-item-icon' + (i === 6 ? ' trinket' : '');
            itemIcon.alt = `Item ${id}`;
            itemIcon.src = `https://ddragon.leagueoflegends.com/cdn/${v}/img/item/${id}.png`;
            hideOnError(itemIcon);
            line3.appendChild(itemIcon);
        });
        body.appendChild(line3);
        row.appendChild(body);

        listEl.appendChild(row);
    }

    if (hasMore) {
        const btn = document.createElement('button');
        btn.className = 'load-more-btn';
        btn.disabled = loadingMore;
        btn.textContent = loadingMore ? 'Loading...' : 'Load more';
        btn.addEventListener('click', loadMore);
        listEl.appendChild(btn);
    }

    if (hadRowFocus) {
        listEl.querySelector('.match-row.selected').focus({ preventScroll: true });
    }

    if (failedGames > 0) {
        const failedEl = document.createElement('div');
        failedEl.className = 'load-more-error';
        failedEl.textContent = `${failedGames} ${failedGames === 1 ? 'game' : 'games'} couldn't load. Search again to retry.`;
        listEl.appendChild(failedEl);
    }
}

function selectMatch(matchId) {
    if (matchId !== null) markGuide('game');
    selectedMatchId = matchId;
    renderMatchHistory();
    renderSelection();
}

function currentMatches() {
    return selectedMatchId === null
        ? lastMatches
        : lastMatches.filter(m => m.matchId === selectedMatchId);
}

function currentDeaths() {
    return selectedMatchId === null
        ? lastDeaths
        : lastDeaths.filter(d => d.matchId === selectedMatchId);
}

function visibleDeaths() {
    const deaths = currentDeaths();
    return currentPhase === 'all' ? deaths : deaths.filter(d => deathPhase(d) === currentPhase);
}

function renderMap() {
    document.getElementById('dotTooltip').style.display = 'none';
    document.getElementById('insight').textContent = topZoneInsight(currentDeaths(), lastMatches, currentPhase);
    const is3d = currentMode === '3d';
    document.getElementById('rift3d').hidden = !is3d;
    for (const layer of document.querySelectorAll('.map-container .map-layer')) layer.hidden = is3d;
    const deaths = visibleDeaths();
    if (is3d) render3d();
    else if (currentMode === 'dots') renderDots(deaths);
    else renderHeatmap(deaths);
}

// Same unit square the 3D scene uses: x right, z toward the blue side.
const toPlane = deaths => deaths.map(d => {
    const { canvasX, canvasY } = gameToCanvas(d.x, d.y, 1);
    return [canvasX - 0.5, canvasY - 0.5];
});

// Three.js loads only the first time someone opens the 3D view.
let rift3d = null;
let rift3dLoading = false;
async function render3d() {
    if (rift3d) {
        rift3d.update(toPlane(visibleDeaths()));
        return;
    }
    if (rift3dLoading) return;
    rift3dLoading = true;
    try {
        const { mountRiftScene } = await import('./build/rift3d.js');
        rift3d = mountRiftScene(document.getElementById('rift3d'), '/rift.png', toPlane(visibleDeaths()));
    } catch (err) {
        console.error(err);
        markGuide('turn'); // nothing to turn without WebGL
        document.getElementById('threeDModeBtn').hidden = true;
        currentMode = 'heatmap';
        setModeButtons();
        renderMap();
    } finally {
        rift3dLoading = false;
    }
}

function renderSelection() {
    const deaths = currentDeaths();

    const matches = currentMatches();

    const { topKiller } = computeDeathStats(deaths);

    document.getElementById('totalDeathsStat').textContent = deaths.length;
    document.getElementById('gamesAnalyzedStat').textContent = matches.length;
    document.getElementById('mostCommonKillerStat').textContent = displayName(topKiller);
    renderKillerIcon(topKiller);
    renderDeathBars();

    const winRing = document.getElementById('winRateRing');
    const phaseSegments = document.getElementById('phaseBar').children;
    if (matches.length === 0) {
        winRing.hidden = true;
        for (const seg of phaseSegments) seg.style.flex = '0';
        document.getElementById('winRateStat').textContent = '--';
        document.getElementById('avgKdaStat').textContent = '--';
        document.getElementById('avgDeathsStat').textContent = '--';
        document.getElementById('avgDeathTimeStat').textContent = '--';
        document.getElementById('deathSplitStat').textContent = '--';
    } else {
        const { winRate, avgKda } = computeMatchStats(matches);
        const timing = computeDeathTiming(deaths, matches.length);
        winRing.hidden = false;
        winRing.style.setProperty('--p', winRate);
        [timing.early, timing.mid, timing.late].forEach((n, i) => { phaseSegments[i].style.flex = String(n); });
        document.getElementById('winRateStat').textContent = `${Math.round(winRate)}%`;
        document.getElementById('avgKdaStat').textContent = avgKda.toFixed(2);
        document.getElementById('avgDeathsStat').textContent = timing.avgDeathsPerGame.toFixed(1);
        document.getElementById('avgDeathTimeStat').textContent = formatDuration(Math.round(timing.avgDeathTimeSec));
        document.getElementById('deathSplitStat').textContent = `${timing.early} / ${timing.mid} / ${timing.late}`;
    }

    renderMap();

    const deathListEl = document.getElementById('deathList');
    if (deaths.length === 0) {
        deathListEl.textContent = 'No deaths found in recent Summoner\'s Rift games';
        deathListEl.style.display = 'block';
    } else {
        deathListEl.style.display = 'none';
    }
}


async function renderKillerIcon(killer) {
    const icon = document.getElementById('killerIcon');
    icon.dataset.champ = killer;
    icon.removeAttribute('src');
    if (killer === '--') return;
    const v = await getDdVersion().catch(() => null);
    if (v && icon.dataset.champ === killer) {
        icon.onerror = () => icon.removeAttribute('src');
        icon.src = `https://ddragon.leagueoflegends.com/cdn/${v}/img/champion/${killer}.png`;
    }
}

// One bar per loaded game, oldest on the left; the selected game is gold.
function renderDeathBars() {
    const most = Math.max(1, ...lastMatches.map(m => m.deaths));
    document.getElementById('deathBars').replaceChildren(...[...lastMatches].reverse().map(m => {
        const bar = document.createElement('span');
        bar.style.height = `${Math.max(8, (m.deaths / most) * 100)}%`;
        if (m.matchId === selectedMatchId) bar.className = 'selected';
        return bar;
    }));
}

async function loadMore() {
    if (loadingMore || !hasMore || !currentSearch) return;

    const search = currentSearch;
    const { gameName, tagLine, region } = search;

    loadingMore = true;
    const listEl = document.getElementById('matchHistory');
    const scrollTop = listEl.scrollTop;
    await renderMatchHistory();
    listEl.scrollTop = scrollTop;
    if (currentSearch !== search) return;

    try {
        const res = await fetch(
            `/api/deaths/${region}/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}?start=${nextStart}&count=${PAGE_SIZE}`
        );

        if (!res.ok) {
            if (currentSearch !== search) return;
            let message = 'Could not load more games.';
            try {
                const errBody = await res.json();
                if (errBody && errBody.error) message = errBody.error;
            } catch {
                // keep the default message if the error body isn't JSON
            }
            const btn = listEl.querySelector('.load-more-btn');
            if (btn) {
                btn.disabled = false;
                btn.textContent = 'Load more';
            }
            const errEl = document.createElement('div');
            errEl.className = 'load-more-error';
            errEl.textContent = message;
            listEl.appendChild(errEl);
            return;
        }

        const data = await res.json();
        if (currentSearch !== search) return;

        lastMatches.push(...data.matches);
        lastDeaths.push(...data.deaths);
        hasMore = data.hasMore;
        failedGames += data.failedGames ?? 0;
        nextStart += PAGE_SIZE;
        loadingMore = false; // before rendering, or the button stays disabled

        const scrollTop2 = listEl.scrollTop;
        await renderMatchHistory();
        listEl.scrollTop = scrollTop2;
        renderSelection();
    } catch {
        if (currentSearch !== search) return;
        const btn = listEl.querySelector('.load-more-btn');
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'Load more';
        }
        const errEl = document.createElement('div');
        errEl.className = 'load-more-error';
        errEl.textContent = 'Could not load more games.';
        listEl.appendChild(errEl);
    } finally {
        if (currentSearch === search) loadingMore = false;
    }
}


function resetRefreshUi() {
    clearInterval(refreshTimer);
    refreshTimer = null;
    refreshBtn.disabled = false;
    refreshBtn.textContent = 'Update';
    refreshMsg.textContent = '';
    lastUpdatedAt = null;
    refreshWrap.classList.remove('visible');
}

function renderLastUpdated() {
    if (lastUpdatedAt && refreshTimer === null) {
        refreshMsg.textContent = `Last updated ${timeAgo(lastUpdatedAt, Date.now())}`;
    } else {
        refreshMsg.textContent = '';
    }
}

function startCooldown(seconds) {
    clearInterval(refreshTimer);
    refreshBtn.disabled = true;
    const endTime = Date.now() + seconds * 1000;
    refreshBtn.textContent = 'Update';
    const tick = () => {
        const remaining = Math.max(0, Math.ceil((endTime - Date.now()) / 1000));
        if (remaining <= 0) {
            clearInterval(refreshTimer);
            refreshTimer = null;
            refreshBtn.textContent = 'Update';
            refreshBtn.disabled = false;
            renderLastUpdated();
        } else if (remaining >= 120) {
            refreshMsg.textContent = 'Update available in 2 min';
        } else if (remaining >= 61) {
            refreshMsg.textContent = 'Update available in 1 min';
        } else {
            refreshMsg.textContent = `Update available in ${remaining}s`;
        }
    };
    tick();
    refreshTimer = setInterval(tick, 1000);
}

function clearResults() {
    lastDeaths = [];
    lastMatches = [];
    selectedMatchId = null;
    failedGames = 0;

    const listEl = document.getElementById('matchHistory');
    listEl.innerHTML = '';

    document.getElementById('summonerName').textContent = '--';
    document.getElementById('summonerRegion').textContent = '--';
    document.getElementById('summonerLevel').textContent = '--';
    document.getElementById('summonerRank').textContent = '--';
    document.getElementById('summonerIcon').removeAttribute('src');

    renderSelection();
}

function showNotFound(gameName, tagLine, region) {
    const regionSelect = document.getElementById('region');
    const regionLabel = Array.from(regionSelect.options).find(o => o.value === region)?.text || region;
    showError('404', 'Summoner not found',
        `We couldn't find ${gameName}#${tagLine} in ${regionLabel}. Check the name, tag and region.`);
}

// Errors replace the empty profile and stats, so they can't hide below the map.
function showError(code, title, text) {
    const box = document.getElementById('notFound');
    box.querySelector('.not-found-code').textContent = code;
    box.querySelector('.not-found-title').textContent = title;
    document.getElementById('notFoundText').textContent = text;
    document.querySelector('.page-width').classList.add('not-found-mode');
}


function hideNotFound() {
    document.querySelector('.page-width').classList.remove('not-found-mode');
}


function setSampleMode(on) {
    document.getElementById('sampleBtn').hidden = on;
    document.getElementById('sampleNote').hidden = !on;
}

async function showSample(pushUrl = true) {
    const seq = ++searchSeq;
    stopLoading();
    hasMore = false;
    loadingMore = false;
    currentSearch = null;
    riotIdInput.value = '';
    regionSelect.value = 'na1';
    clearResults();
    resetRefreshUi();
    hideNotFound();

    try {
        const res = await fetch('/sample.json');
        if (!res.ok) throw new Error(`sample.json returned ${res.status}`);
        const data = await res.json();
        await loadChampNames();
        if (seq !== searchSeq) return;
        currentSearch = { sample: true };
        if (pushUrl) history.pushState(null, '', '?sample=1');
        setSampleMode(true);
        renderSearchResults(data);
    } catch (err) {
        if (seq !== searchSeq) return;
        console.error(err);
        showError('', 'Sample data failed to load', 'Reload the page to try again.');
    }
}

function stopLoading() {
    searchBtn.disabled = false;
    searchBtn.classList.remove('loading');
    document.getElementById('loading-overlay').style.display = 'none';
}


async function performSearch(gameName, tagLine, region, pushUrl = true) {
    if (!gameName || !tagLine) {
        showError('', 'Enter a Riot ID', 'Type it as Name#Tag, with the region set to where you play.');
        return;
    }

    const seq = ++searchSeq;
    setSampleMode(false);
    hasMore = false;
    nextStart = 0;
    loadingMore = false;
    currentSearch = null;

    clearResults();

    resetRefreshUi();

    hideNotFound();

    searchBtn.disabled = true;
    searchBtn.classList.add('loading');

    const loadingOverlay = document.getElementById('loading-overlay');
    loadingOverlay.style.display = 'block';

    try {
        const res = await fetch(`/api/deaths/${region}/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}?count=${PAGE_SIZE}`);
        if (seq !== searchSeq) return;

        if (!res.ok) {
            if (res.status === 404) {
                showNotFound(gameName, tagLine, region);
                return;
            }
            let message = 'Something went wrong. Try again in a minute.';
            try {
                const errBody = await res.json();
                if (errBody && errBody.error) message = errBody.error;
            } catch {
                // keep the default message if the error body isn't JSON
            }
            if (seq !== searchSeq) return;
            const title = res.status === 503 ? 'Live search is down'
                : res.status === 429 ? 'Too many searches'
                : 'Search failed';
            showError('', title, message);
            return;
        }

        const data = await res.json();
        await loadChampNames();
        if (seq !== searchSeq) return;
        saveHistoryEntry({ name: gameName, tag: tagLine, region, iconId: data.profile.iconId });
        currentSearch = { gameName, tagLine, region };
        if (typeof data.cooldownRemaining === 'number' && data.cooldownRemaining > 0) {
            startCooldown(data.cooldownRemaining);
        }
        if (pushUrl) {
            const params = new URLSearchParams({ riotId: gameName, tag: tagLine, region });
            const nextSearch = `?${params}`;
            if (nextSearch !== window.location.search) {
                history.pushState(null, '', nextSearch);
            }
        }
        hasMore = data.hasMore;
        failedGames = data.failedGames ?? 0;
        nextStart = PAGE_SIZE;
        refreshWrap.classList.add('visible');
        renderSearchResults(data);
        lastUpdatedAt = typeof data.updatedAt === 'number' ? data.updatedAt : null;
        renderLastUpdated();
    } catch (err) {
        if (seq !== searchSeq) return;
        console.error(err);
        showError('', 'Search failed', 'Could not reach the server. Check your connection and try again.');
    } finally {
        if (seq === searchSeq) stopLoading();
    }
}

async function refresh() {
    if (refreshing || loadingMore || !currentSearch) return;

    const search = currentSearch;
    refreshing = true;
    refreshBtn.disabled = true;
    refreshBtn.textContent = 'Updating...';
    refreshBtn.setAttribute('aria-busy', 'true');
    refreshMsg.textContent = '';

    try {
        const { gameName, tagLine, region } = search;
        const res = await fetch(`/api/deaths/${region}/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}?refresh=1&count=${PAGE_SIZE}`);

        if (!res.ok) {
            if (currentSearch !== search) return;
            let retryAfter = null;
            let message = 'Could not refresh.';
            try {
                const errBody = await res.json();
                if (res.status === 429 && typeof errBody.retryAfter === 'number') {
                    retryAfter = errBody.retryAfter;
                } else if (errBody && errBody.error) {
                    message = errBody.error;
                }
            } catch {
                // keep default message if body isn't JSON
            }
            if (retryAfter !== null) {
                startCooldown(retryAfter);
            } else {
                refreshMsg.textContent = message;
                refreshBtn.disabled = false;
                refreshBtn.textContent = 'Update';
            }
            return;
        }

        const data = await res.json();
        if (currentSearch !== search) return;

        hasMore = data.hasMore;
        failedGames = data.failedGames ?? 0;
        nextStart = PAGE_SIZE;
        renderSearchResults(data);
        lastUpdatedAt = typeof data.updatedAt === 'number' ? data.updatedAt : null;
        startCooldown(120);
    } catch {
        if (currentSearch !== search) return;
        refreshMsg.textContent = 'Could not reach the server.';
        refreshBtn.disabled = false;
        refreshBtn.textContent = 'Update';
    } finally {
        refreshing = false;
        refreshBtn.removeAttribute('aria-busy');
    }
}

searchBtn.addEventListener('click', () => {
    const raw = document.getElementById('riotId').value;
    const [gameName, tagLine] = raw.split('#').map(s => s.trim());
    const region = document.getElementById('region').value;
    performSearch(gameName, tagLine, region);
});

document.getElementById('sampleBtn').addEventListener('click', () => showSample());

refreshBtn.addEventListener('click', () => refresh());

canvas.addEventListener('mousemove', (e) => {
    if (currentMode !== 'dots') return;

    const rect = canvas.getBoundingClientRect();
    const scale = canvas.width / rect.width;
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const mouseX = cssX * scale;
    const mouseY = cssY * scale;

    let closest = null;
    let closestDist = Infinity;

    const deaths = visibleDeaths();
    for (const death of deaths) {
        const { canvasX, canvasY } = gameToCanvas(death.x, death.y);
        const dist = Math.hypot(mouseX - canvasX, mouseY - canvasY);
        if (dist < closestDist) {
            closestDist = dist;
            closest = death;
        }
    }

    const tooltip = document.getElementById('dotTooltip');
    const hovered = closest && closestDist < 10 ? closest : null;

    renderDots(deaths, hovered);

    if (hovered) {
        tooltip.textContent = `${hovered.time} - ${hovered.killedBy ? `killed by ${displayName(hovered.killedBy)}` : 'executed'}`;
        tooltip.style.display = 'block';

        const tooltipWidth = tooltip.offsetWidth;
        const tooltipHeight = tooltip.offsetHeight;

        let left = cssX + 10;
        let top = cssY + 10;

        if (left + tooltipWidth > rect.width) left = cssX - tooltipWidth - 10;
        if (top + tooltipHeight > rect.height) top = cssY - tooltipHeight - 10;

        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${top}px`;
    } else {
        tooltip.style.display = 'none';
    }
});

riotIdInput.addEventListener('focus', renderHistoryDropdown);
riotIdInput.addEventListener('click', renderHistoryDropdown);
riotIdInput.addEventListener('input', renderHistoryDropdown);
riotIdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        hideHistoryDropdown();
        searchBtn.click();
    } else if (e.key === 'Escape') {
        hideHistoryDropdown();
    }
});

document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) {
        hideHistoryDropdown();
    }
});

function setActive(btn, active) {
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    if (active) moveThumb(btn.parentElement, btn); // the old button may still be marked active here
}

// Offsets rather than a fixed slot width, so the pill fits each label and follows wrapped rows on phones.
function moveThumb(group, active = group.querySelector('button.active')) {
    const thumb = group.querySelector('.toggle-thumb');
    if (!active) return;
    thumb.style.width = `${active.offsetWidth}px`;
    thumb.style.height = `${active.offsetHeight}px`;
    thumb.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
}

// Re-measure when fonts load, the 3D button hides, or the row wraps.
for (const group of document.querySelectorAll('.view-toggle')) {
    new ResizeObserver(() => moveThumb(group)).observe(group);
}

function setModeButtons() {
    setActive(document.getElementById('heatmapModeBtn'), currentMode === 'heatmap');
    setActive(document.getElementById('dotsModeBtn'), currentMode === 'dots');
    setActive(document.getElementById('threeDModeBtn'), currentMode === '3d');
}

// Leaving 3D flies the camera straight down before swapping in the flat map, so it reads as the same
// board seen from above; coming back, the columns rise out of it again.
async function setMode(mode) {
    if (mode !== '3d') markGuide('flatten');
    if (mode === currentMode) return;
    const from3d = currentMode === '3d';
    currentMode = mode;
    setModeButtons();
    if (from3d && rift3d) {
        await rift3d.flatten(true);
        if (currentMode === '3d') return; // switched back mid-flight
    }
    renderMap();
    if (mode === '3d') rift3d?.flatten(false);
}

document.getElementById('threeDModeBtn').addEventListener('click', () => setMode('3d'));
document.getElementById('heatmapModeBtn').addEventListener('click', () => setMode('heatmap'));
document.getElementById('dotsModeBtn').addEventListener('click', () => setMode('dots'));

const phaseButtons = document.querySelectorAll('#phaseToggle button');
for (const btn of phaseButtons) {
    btn.addEventListener('click', () => {
        currentPhase = btn.dataset.phase;
        phaseButtons.forEach(b => setActive(b, b === btn));
        renderMap();
    });
}

// Walks a first visit from the 3D view to the flat views and single games. Remembered per browser.
const GUIDE_KEY = 'lolDeathmapGuide';
const GUIDE_STEPS = ['turn', 'flatten', 'game'];
const GUIDE_TARGETS = { flatten: 'heatmapModeBtn', game: 'matchHistory' };
const guideDone = new Set();
try {
    const saved = JSON.parse(localStorage.getItem(GUIDE_KEY));
    if (Array.isArray(saved)) saved.forEach(s => guideDone.add(s));
} catch {
    // unreadable or blocked storage: show the guide
}

function renderGuide() {
    const current = GUIDE_STEPS.find(s => !guideDone.has(s));
    for (const li of document.getElementById('guide').children) {
        li.classList.toggle('done', guideDone.has(li.dataset.step));
        li.classList.toggle('current', li.dataset.step === current);
    }
    for (const [step, id] of Object.entries(GUIDE_TARGETS)) {
        document.getElementById(id).classList.toggle('nudge', step === current);
    }
}

function markGuide(step) {
    if (guideDone.has(step)) return;
    guideDone.add(step);
    try {
        localStorage.setItem(GUIDE_KEY, JSON.stringify([...guideDone]));
    } catch {
        // storage full or blocked: the guide just shows again next visit
    }
    renderGuide();
}

// Finished guides stay up with all steps ticked until the next visit, so the map doesn't jump.
document.getElementById('guide').hidden = GUIDE_STEPS.every(s => guideDone.has(s));
renderGuide();
const rift3dBox = document.getElementById('rift3d');
rift3dBox.addEventListener('pointerdown', () => markGuide('turn'));
rift3dBox.addEventListener('keydown', e => { if (e.key.startsWith('Arrow')) markGuide('turn'); });

const params = new URLSearchParams(window.location.search);
const urlRiotId = params.get('riotId');
const urlTag = params.get('tag');
const urlRegion = params.get('region');

if (params.get('sample') === '1') {
    showSample(false);
} else if (urlRiotId && urlTag) {
    document.getElementById('riotId').value = `${urlRiotId}#${urlTag}`;
    document.getElementById('region').value = urlRegion || 'na1';
    performSearch(urlRiotId, urlTag, urlRegion || 'na1', false);
} else {
    renderMap(); // empty board, so the page doesn't open on a blank box
}

window.addEventListener('popstate', () => {
    const urlParams = new URLSearchParams(window.location.search);
    const riotId = urlParams.get('riotId');
    const tag = urlParams.get('tag');
    const region = urlParams.get('region') || 'na1';
    if (urlParams.get('sample') === '1') {
        showSample(false);
    } else if (riotId && tag) {
        document.getElementById('riotId').value = `${riotId}#${tag}`;
        document.getElementById('region').value = region;
        performSearch(riotId, tag, region, false);
    } else {
        setSampleMode(false);
        searchSeq += 1; // drop any search still in flight
        stopLoading();
        clearResults();
        resetRefreshUi();
        hideNotFound();
        hasMore = false;
        nextStart = 0;
        loadingMore = false;
        currentSearch = null;
        document.getElementById('riotId').value = '';
    }
});