(() => {
  'use strict';

  const PAGE_SIZE = 24;
  const DEFAULT_DISPLAY_CONFIG = {
    categoryOrder: ['洋服タグ', '髪型タグ', 'アクセサリータグ', 'その他タグ'],
    categoryLabels: {},
    tagOrder: {},
    tagLabels: {},
    breakAfter: {},
    breakAfterDesktop: {},
    breakAfterMobile: {},
  };

  const state = {
    data: null,
    displayConfig: DEFAULT_DISPLAY_CONFIG,
    andTags: new Set(),
    orTags: new Set(),
    excludeTags: new Set(),
    results: [],
    visibleCount: PAGE_SIZE,
    view: 'search',
    sortOrder: 'newest',
    rankingType: 'combination',
    rankingSortOrder: 'desc',
    pinnedFilter: null,
  };

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));

  function showLoadError(message) {
    $('#load-error').hidden = false;
    $('#load-error-message').textContent = message;
  }

  async function loadDisplayConfig() {
    try {
      const response = await fetch('./data/tag-display.json', { cache: 'no-store' });
      if (!response.ok) return DEFAULT_DISPLAY_CONFIG;
      const config = await response.json();
      return {
        ...DEFAULT_DISPLAY_CONFIG,
        ...config,
        categoryLabels: config.categoryLabels || {},
        tagOrder: config.tagOrder || {},
        tagLabels: config.tagLabels || {},
        breakAfter: config.breakAfter || {},
        breakAfterDesktop: config.breakAfterDesktop || {},
        breakAfterMobile: config.breakAfterMobile || {},
      };
    } catch {
      return DEFAULT_DISPLAY_CONFIG;
    }
  }

  async function loadArchiveData() {
    try {
      const [response, displayConfig] = await Promise.all([
        fetch('./data/archive.json', { cache: 'no-store' }),
        loadDisplayConfig(),
      ]);
      if (!response.ok) throw new Error(`archive.json の読み込みに失敗しました（HTTP ${response.status}）。`);
      const data = await response.json();
      if (!data || !Array.isArray(data.videos) || !data.rankings) {
        throw new Error('archive.json の中に videos または rankings が見つかりません。STEP 8の変換プログラムを確認してください。');
      }
      state.data = data;
      state.displayConfig = displayConfig;
      $('#load-error').hidden = true;
      renderSummary();
      renderTagGroups();
      updateFilterSummaries();
      renderRankings();
      runSearch();
    } catch (error) {
      showLoadError(error.message || '不明なエラーが発生しました。');
    }
  }

  function renderSummary() {
    const summary = state.data.summary || {};
    const items = [
      `配信 ${Number(summary.videoCount || state.data.videos.length).toLocaleString('ja-JP')}件`,
      `衣装パターン ${Number(summary.patternCount || 0).toLocaleString('ja-JP')}件`,
      `タグ ${Number(summary.singleTagCount || 0).toLocaleString('ja-JP')}種類`,
    ];
    $('#summary').replaceChildren(...items.map((item) => {
      const span = document.createElement('span');
      span.className = 'summary-pill';
      span.textContent = item;
      return span;
    }));
  }

  function displayTagName(tag) {
    return Object.prototype.hasOwnProperty.call(state.displayConfig.tagLabels, tag)
      ? String(state.displayConfig.tagLabels[tag])
      : tag;
  }

  function displayCategoryName(category) {
    return state.displayConfig.categoryLabels[category] || category || 'その他';
  }

  function orderCategories(categories) {
    const preferred = state.displayConfig.categoryOrder || [];
    const orderIndex = new Map(preferred.map((name, index) => [name, index]));
    return categories
      .map((category, index) => ({ category, index }))
      .sort((a, b) => {
        const ai = orderIndex.has(a.category.category) ? orderIndex.get(a.category.category) : Number.MAX_SAFE_INTEGER;
        const bi = orderIndex.has(b.category.category) ? orderIndex.get(b.category.category) : Number.MAX_SAFE_INTEGER;
        return ai - bi || a.index - b.index;
      })
      .map((item) => item.category);
  }

  function orderTags(categoryName, tags) {
    const preferred = state.displayConfig.tagOrder[categoryName] || [];
    const orderIndex = new Map(preferred.map((tag, index) => [tag, index]));
    return tags
      .map((tag, index) => ({ tag, index }))
      .sort((a, b) => {
        const ai = orderIndex.has(a.tag) ? orderIndex.get(a.tag) : Number.MAX_SAFE_INTEGER;
        const bi = orderIndex.has(b.tag) ? orderIndex.get(b.tag) : Number.MAX_SAFE_INTEGER;
        return ai - bi || a.index - b.index;
      })
      .map((item) => item.tag);
  }

  // 検索欄と同じカテゴリ順・カテゴリ内タグ順でタグを並べる。
  function sortTagsLikeSearch(tags) {
    const order = new Map();
    let position = 0;
    const categories = orderCategories(Array.isArray(state.data?.tagCategories) ? state.data.tagCategories : []);
    categories.forEach((category) => {
      const categoryName = category.category || '';
      const categoryTags = orderTags(categoryName, Array.isArray(category.tags) ? category.tags : []);
      categoryTags.forEach((tag) => {
        if (!order.has(tag)) order.set(tag, position++);
      });
    });
    return (tags || []).slice().sort((a, b) => {
      const ai = order.has(a) ? order.get(a) : Number.MAX_SAFE_INTEGER;
      const bi = order.has(b) ? order.get(b) : Number.MAX_SAFE_INTEGER;
      return ai - bi || String(a).localeCompare(String(b), 'ja');
    });
  }

  function makeTagCheckbox(tag, kind, uniqueIndex) {
    const label = document.createElement('label');
    label.className = 'tag-option';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = tag;
    input.dataset.kind = kind;
    input.id = `${kind}-tag-${uniqueIndex}`;
    const target = kind === 'and' ? state.andTags : kind === 'or' ? state.orTags : state.excludeTags;
    input.checked = target.has(tag);
    input.addEventListener('change', () => {
      if (input.checked) target.add(tag); else target.delete(tag);
      state.pinnedFilter = null;
      $('#search-validation').textContent = '';
      updateFilterSummaries();
    });
    const text = document.createElement('span');
    text.textContent = displayTagName(tag);
    text.title = tag;
    label.append(input, text);
    return label;
  }

  function buildTagGroups(container, kind) {
    container.replaceChildren();
    const categories = orderCategories(Array.isArray(state.data.tagCategories) ? state.data.tagCategories : []);
    const used = new Set();
    let uniqueIndex = 0;

    categories.forEach((category) => {
      const rawTags = (Array.isArray(category.tags) ? category.tags : []).filter((tag) => {
        if (!tag || used.has(tag)) return false;
        used.add(tag);
        return true;
      });
      const tags = orderTags(category.category || '', rawTags);
      if (!tags.length) return;
      const group = document.createElement('section');
      group.className = `tag-group ${kind === 'exclude' ? 'exclude-groups' : ''}`;
      const heading = document.createElement('h4');
      heading.className = 'tag-group-title';
      heading.textContent = displayCategoryName(category.category);
      const options = document.createElement('div');
      options.className = 'tag-options';
      const legacyBreaks = state.displayConfig.breakAfter[category.category] || [];
      const desktopBreakAfter = new Set(state.displayConfig.breakAfterDesktop[category.category] ?? legacyBreaks);
      const mobileBreakAfter = new Set(state.displayConfig.breakAfterMobile[category.category] ?? legacyBreaks);
      tags.forEach((tag) => {
        options.appendChild(makeTagCheckbox(tag, kind, uniqueIndex++));
        if (desktopBreakAfter.has(tag)) {
          const lineBreak = document.createElement('span');
          lineBreak.className = 'tag-row-break tag-row-break-desktop';
          lineBreak.setAttribute('aria-hidden', 'true');
          options.appendChild(lineBreak);
        }
        if (mobileBreakAfter.has(tag)) {
          const lineBreak = document.createElement('span');
          lineBreak.className = 'tag-row-break tag-row-break-mobile';
          lineBreak.setAttribute('aria-hidden', 'true');
          options.appendChild(lineBreak);
        }
      });
      group.append(heading, options);
      container.appendChild(group);
    });

    const allPatternTags = new Set();
    state.data.videos.forEach((video) => (video.patterns || []).forEach((pattern) => (pattern.tags || []).forEach((tag) => allPatternTags.add(tag))));
    const unlisted = Array.from(allPatternTags).filter((tag) => !used.has(tag)).sort((a, b) => a.localeCompare(b, 'ja'));
    if (unlisted.length) {
      const group = document.createElement('section');
      group.className = `tag-group ${kind === 'exclude' ? 'exclude-groups' : ''}`;
      const heading = document.createElement('h4');
      heading.className = 'tag-group-title';
      heading.textContent = 'タグ一覧に未登録のタグ';
      const options = document.createElement('div');
      options.className = 'tag-options';
      unlisted.forEach((tag) => options.appendChild(makeTagCheckbox(tag, kind, uniqueIndex++)));
      group.append(heading, options);
      container.appendChild(group);
    }
  }

  function renderTagGroups() {
    buildTagGroups($('#and-tags'), 'and');
    buildTagGroups($('#or-tags'), 'or');
    buildTagGroups($('#exclude-tags'), 'exclude');
  }

  function updateFilterSummaries() {
    $('#and-count').textContent = `${state.andTags.size}件選択中`;
    $('#or-count').textContent = `${state.orTags.size}件選択中`;
    $('#not-count').textContent = `${state.excludeTags.size}件選択中`;
    const from = $('#date-from')?.value || '';
    const to = $('#date-to')?.value || '';
    $('#date-summary').textContent = from || to ? `${from || '指定なし'} ～ ${to || '指定なし'}` : '指定なし';
    const total = state.andTags.size + state.orTags.size + state.excludeTags.size + (from || to ? 1 : 0);
    $('#active-filter-count').textContent = total ? `${total}項目の条件を指定中` : '条件なし';
  }

  function switchView(view) {
    state.view = view;
    $('#search-view').classList.toggle('is-visible', view === 'search');
    $('#ranking-view').classList.toggle('is-visible', view === 'ranking');
    $$('.nav-button').forEach((button) => {
      const active = button.dataset.view === view;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-current', active ? 'page' : 'false');
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function getMatchingPatterns(video) {
    const patterns = Array.isArray(video.patterns) ? video.patterns : [];
    return patterns.filter((pattern) => {
      const tags = new Set(Array.isArray(pattern.tags) ? pattern.tags : []);
      const andMatches = Array.from(state.andTags).every((tag) => tags.has(tag));
      const orMatches = state.orTags.size === 0 || Array.from(state.orTags).some((tag) => tags.has(tag));
      const hasExcludedTag = Array.from(state.excludeTags).some((tag) => tags.has(tag));
      if (!andMatches || !orMatches || hasExcludedTag) return false;
      if (state.pinnedFilter?.type === 'combination') return state.pinnedFilter.keys.includes(pattern.combinationKey);
      return true;
    });
  }

  function sortResults() {
    const direction = state.sortOrder === 'oldest' ? 1 : -1;
    state.results.sort((a, b) => {
      const dateA = a.date || '';
      const dateB = b.date || '';
      if (dateA !== dateB) {
        if (!dateA) return 1;
        if (!dateB) return -1;
        return direction * dateA.localeCompare(dateB);
      }
      return (a.title || '').localeCompare(b.title || '', 'ja');
    });
  }

  function runSearch() {
    if (!state.data) return;
    const from = $('#date-from').value;
    const to = $('#date-to').value;
    const validation = $('#search-validation');
    validation.textContent = '';
    if (from && to && from > to) {
      validation.textContent = '開始日は終了日より前の日付を指定してください。';
      return;
    }
    state.results = state.data.videos.filter((video) => {
      if (from && (!video.date || video.date < from)) return false;
      if (to && (!video.date || video.date > to)) return false;
      const matchingPatterns = getMatchingPatterns(video);
      video.__matchingPatterns = matchingPatterns;
      return matchingPatterns.length > 0;
    });
    sortResults();
    state.visibleCount = PAGE_SIZE;
    renderResults();
  }

  function formatDate(date) {
    if (!date) return '日付不明';
    const parts = date.split('-');
    if (parts.length !== 3) return date;
    return `${Number(parts[0])}年${Number(parts[1])}月${Number(parts[2])}日`;
  }

  function createArchiveCard(video) {
    const card = document.createElement('article');
    card.className = 'archive-card';
    const link = document.createElement('a');
    link.className = 'archive-thumb-link';
    link.href = video.url || `https://www.youtube.com/watch?v=${encodeURIComponent(video.videoId || '')}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', `${video.title || '配信アーカイブ'}をYouTubeで開く`);
    const img = document.createElement('img');
    img.className = 'archive-thumb';
    img.src = video.thumbnail || `https://i.ytimg.com/vi/${encodeURIComponent(video.videoId || '')}/hqdefault.jpg`;
    img.alt = `${video.title || '配信アーカイブ'}のサムネイル`;
    img.loading = 'lazy';
    img.onerror = () => {
      const placeholder = document.createElement('span');
      placeholder.className = 'thumb-placeholder';
      placeholder.textContent = 'サムネイルを表示できません';
      link.replaceChildren(placeholder);
    };
    link.appendChild(img);

    const info = document.createElement('div');
    info.className = 'archive-info';
    const date = document.createElement('p');
    date.className = 'archive-date';
    date.textContent = formatDate(video.date);
    const title = document.createElement('a');
    title.className = 'archive-title';
    title.href = link.href;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
    title.textContent = video.title || '（タイトル未登録）';
    const watch = document.createElement('a');
    watch.className = 'archive-watch';
    watch.href = link.href;
    watch.target = '_blank';
    watch.rel = 'noopener noreferrer';
    watch.textContent = 'YouTubeでアーカイブを開く ↗';
    info.append(date, title, watch);
    card.append(link, info);
    return card;
  }

  function renderResults() {
    const container = $('#results');
    container.replaceChildren();
    const total = state.results.length;
    $('#result-count').textContent = `${total.toLocaleString('ja-JP')}件`;
    const sortLabel = state.sortOrder === 'oldest' ? '古い配信日順' : '新しい配信日順';
    $('#result-description').textContent = total
      ? `${sortLabel}・${Math.min(state.visibleCount, total).toLocaleString('ja-JP')}件を表示中`
      : '条件に一致する配信はありません。';
    if (!total) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const icon = document.createElement('span'); icon.className = 'empty-icon'; icon.textContent = '⌕';
      const strong = document.createElement('strong'); strong.textContent = '該当する配信がありません';
      const p = document.createElement('p'); p.textContent = 'タグや期間の条件を少し変えて、もう一度検索してみてください。';
      empty.append(icon, strong, p); container.appendChild(empty);
    } else {
      state.results.slice(0, state.visibleCount).forEach((video) => container.appendChild(createArchiveCard(video)));
    }
    $('#load-more').hidden = total <= state.visibleCount;
  }

  function countRankingGroups(entries) {
    return new Set(entries.map((item) => Number(item.patternCount || 0))).size;
  }

  function renderRankings() {
    const singleEntries = state.data.rankings.singleTags || [];
    const combinationEntries = state.data.rankings.combinations || [];
    renderRankingList($('#single-ranking'), singleEntries, 'single');
    renderRankingList($('#combination-ranking'), combinationEntries, 'combination');
    $('#single-ranking-count').textContent = `${countRankingGroups(singleEntries).toLocaleString('ja-JP')}順位`;
    $('#combination-ranking-count').textContent = `${countRankingGroups(combinationEntries).toLocaleString('ja-JP')}順位`;
    setRankingType(state.rankingType);
  }

  function setRankingType(type) {
    state.rankingType = type;
    const isSingle = type === 'single';
    $('#single-ranking-panel').hidden = !isSingle;
    $('#combination-ranking-panel').hidden = isSingle;
    $('#ranking-single-tab').classList.toggle('is-active', isSingle);
    $('#ranking-combination-tab').classList.toggle('is-active', !isSingle);
    $('#ranking-single-tab').setAttribute('aria-pressed', String(isSingle));
    $('#ranking-combination-tab').setAttribute('aria-pressed', String(!isSingle));
  }

  function renderRankingList(container, entries, type) {
    container.replaceChildren();
    const sortedEntries = entries.slice().sort((a, b) => {
      const aCount = Number(a.patternCount || 0);
      const bCount = Number(b.patternCount || 0);
      const primary = state.rankingSortOrder === 'asc' ? aCount - bCount : bCount - aCount;
      if (primary !== 0) return primary;
      if (type === 'single') {
        return sortTagsLikeSearch([a.tag, b.tag]).indexOf(a.tag) === 0 ? -1 : 1;
      }
      const aLabel = sortTagsLikeSearch(a.tags || []).map(displayTagName).join(' ＋ ');
      const bLabel = sortTagsLikeSearch(b.tags || []).map(displayTagName).join(' ＋ ');
      return aLabel.localeCompare(bLabel, 'ja');
    });

    if (!sortedEntries.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'ランキングデータがありません。';
      container.appendChild(empty);
      return;
    }

    // 同じ登場パターン数の項目をひとつの順位グループにまとめる。
    const groups = [];
    sortedEntries.forEach((item) => {
      const count = Number(item.patternCount || 0);
      let group = groups[groups.length - 1];
      if (!group || group.patternCount !== count) {
        group = { patternCount: count, items: [] };
        groups.push(group);
      }
      group.items.push(item);
    });
    const maxPattern = Math.max(1, ...groups.map((group) => group.patternCount));
    groups.forEach((group, index) => {
      const card = document.createElement('article'); card.className = 'rank-card';
      const cardHeader = document.createElement('div'); cardHeader.className = 'rank-card-header';
      const number = document.createElement('div'); number.className = 'rank-number'; number.textContent = String(index + 1);
      const metrics = document.createElement('div'); metrics.className = 'rank-metrics';
      metrics.appendChild(makeMetric('登場数', group.patternCount, maxPattern));
      cardHeader.append(number, metrics);

      const labels = group.items.map((item) => type === 'single'
        ? displayTagName(item.tag)
        : sortTagsLikeSearch(item.tags || []).map(displayTagName).join(' ＋ '));
      const itemList = document.createElement('div'); itemList.className = 'rank-select-list';
      group.items.forEach((item, itemIndex) => {
        const button = document.createElement('button');
        button.className = 'rank-select';
        button.type = 'button';
        button.textContent = labels[itemIndex];
        button.title = labels[itemIndex];
        button.addEventListener('click', () => {
          state.andTags.clear(); state.orTags.clear(); state.excludeTags.clear();
          $('#date-from').value = ''; $('#date-to').value = '';
          state.pinnedFilter = null;
          if (type === 'single') {
            state.orTags.add(item.tag);
            $('#or-filter').open = true;
            $('#and-filter').open = false;
          } else {
            // 同順位グループ全体ではなく、クリックされた1パターンだけに絞り込む。
            state.pinnedFilter = {
              type: 'combination',
              keys: [(item.tags || []).join('||')],
            };
            $('#and-filter').open = false;
            $('#or-filter').open = false;
          }
          $('#not-filter').open = false;
          $('#date-filter').open = false;
          renderTagGroups(); updateFilterSummaries();
          switchView('search'); runSearch();
          $('#result-description').textContent = type === 'single'
            ? `タグ「${labels[itemIndex]}」を含む衣装パターンの配信`
            : `衣装「${labels[itemIndex]}」と一致する組み合わせの配信`;
          requestAnimationFrame(() => requestAnimationFrame(() => {
            document.querySelector('.results-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }));
        });
        itemList.appendChild(button);
      });
      card.append(cardHeader, itemList);
      container.appendChild(card);
    });
  }

  function refreshRankingLists() {
    if (!state.data) return;
    renderRankingList($('#single-ranking'), state.data.rankings.singleTags || [], 'single');
    renderRankingList($('#combination-ranking'), state.data.rankings.combinations || [], 'combination');
  }

  function makeMetric(label, value, maxValue) {
    const wrap = document.createElement('div');
    const line = document.createElement('div'); line.className = 'metric-label';
    const name = document.createElement('span'); name.textContent = label;
    const count = document.createElement('strong'); count.textContent = value.toLocaleString('ja-JP');
    line.append(name, count);
    const track = document.createElement('div'); track.className = 'metric-track';
    const fill = document.createElement('div'); fill.className = 'metric-fill'; fill.style.width = `${Math.max(0, Math.min(100, value / maxValue * 100))}%`;
    track.appendChild(fill); wrap.append(line, track); return wrap;
  }

  function resetSearch() {
    state.andTags.clear(); state.orTags.clear(); state.excludeTags.clear(); state.pinnedFilter = null;
    $('#date-from').value = ''; $('#date-to').value = '';
    $('#sort-order').value = 'newest'; state.sortOrder = 'newest';
    ['and-filter', 'or-filter', 'not-filter', 'date-filter'].forEach((id) => { $(`#${id}`).open = false; });
    renderTagGroups(); updateFilterSummaries(); runSearch();
  }

  function attachEvents() {
    $$('.nav-button').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.view)));
    $('#search-button').addEventListener('click', () => { state.pinnedFilter = null; runSearch(); });
    $('#reset-button').addEventListener('click', resetSearch);
    $('#load-more').addEventListener('click', () => { state.visibleCount += PAGE_SIZE; renderResults(); });
    $('#date-from').addEventListener('change', () => { state.pinnedFilter = null; updateFilterSummaries(); });
    $('#date-to').addEventListener('change', () => { state.pinnedFilter = null; updateFilterSummaries(); });
    $('#sort-order').addEventListener('change', (event) => {
      state.sortOrder = event.target.value;
      sortResults();
      renderResults();
    });
    $('#ranking-single-tab').addEventListener('click', () => setRankingType('single'));
    $('#ranking-combination-tab').addEventListener('click', () => setRankingType('combination'));
    $('#ranking-sort-order').addEventListener('change', (event) => {
      state.rankingSortOrder = event.target.value;
      refreshRankingLists();
    });
  }

  attachEvents();
  loadArchiveData();
})();
