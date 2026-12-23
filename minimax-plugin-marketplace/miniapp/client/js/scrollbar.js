// Shared custom overlay scrollbars: thin, track-free thumbs that fade out when idle.
// Geometry is pure and safe to import in Node; DOM work only runs inside initCustomScrollbars.

const LAYER_ID = 'custom-scrollbar-layer';
const HIDE_DELAY_MS = 1000;
const THUMB_SIZE = 4;
const EDGE_INSET = 3;
const MIN_THUMB = 20;
const SCROLL_OVERFLOW = /^(auto|scroll|overlay)$/;

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function computeScrollThumb(options) {
  const { viewport, content, position, trackLength, minThumb = MIN_THUMB } = options || {};
  if (!Number.isFinite(viewport) || !Number.isFinite(content) || !Number.isFinite(position) || !Number.isFinite(trackLength)) return null;
  if (viewport <= 0 || content <= viewport + 1 || trackLength <= 0) return null;
  const min = Number.isFinite(minThumb) && minThumb > 0 ? minThumb : 0;
  const length = Math.min(trackLength, Math.max(min, (trackLength * viewport) / content));
  const maxPosition = content - viewport;
  const ratio = maxPosition > 0 ? clamp(position / maxPosition, 0, 1) : 0;
  return { length, offset: (trackLength - length) * ratio };
}

let controller = null;

function initCustomScrollbars() {
  if (controller) return controller;
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  if (!document.body) return null;

  let layer = document.getElementById(LAYER_ID);
  if (!layer) {
    layer = document.createElement('div');
    layer.id = LAYER_ID;
    layer.className = 'custom-scrollbar-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);
  }

  const records = new Map();
  let hideTimer = null;

  function createThumb(axis) {
    const node = document.createElement('div');
    node.className = 'custom-scrollbar-thumb custom-scrollbar-thumb-' + axis;
    layer.appendChild(node);
    return node;
  }

  function recordFor(el) {
    let record = records.get(el);
    if (!record) {
      record = { vertical: createThumb('vertical'), horizontal: createThumb('horizontal') };
      records.set(el, record);
    }
    return record;
  }

  function dropRecord(el, record) {
    record.vertical.remove();
    record.horizontal.remove();
    records.delete(el);
  }

  function axesOf(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el === document.body || el === document.documentElement) return null;
    const style = window.getComputedStyle(el);
    const vertical = SCROLL_OVERFLOW.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
    const horizontal = SCROLL_OVERFLOW.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
    if (!vertical && !horizontal) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return { vertical, horizontal };
  }

  function clipOf(el) {
    const clip = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    let parent = el.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const style = window.getComputedStyle(parent);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        const rect = parent.getBoundingClientRect();
        clip.left = Math.max(clip.left, rect.left);
        clip.top = Math.max(clip.top, rect.top);
        clip.right = Math.min(clip.right, rect.right);
        clip.bottom = Math.min(clip.bottom, rect.bottom);
      }
      parent = parent.parentElement;
    }
    return clip;
  }

  function refresh(el) {
    const axes = axesOf(el);
    const existing = records.get(el);
    if (!axes) {
      if (existing) {
        existing.vertical.classList.remove('is-visible');
        existing.horizontal.classList.remove('is-visible');
        if (!el.isConnected) dropRecord(el, existing);
      }
      return;
    }
    const record = existing || recordFor(el);
    const rect = el.getBoundingClientRect();
    const clip = clipOf(el);

    if (axes.vertical) {
      const left = rect.right - EDGE_INSET - THUMB_SIZE;
      const trackTop = Math.max(rect.top + EDGE_INSET, clip.top + EDGE_INSET);
      const trackBottom = Math.min(rect.bottom - EDGE_INSET, clip.bottom - EDGE_INSET);
      const inView = left + THUMB_SIZE > clip.left && left < clip.right && trackBottom > trackTop;
      const geom = inView
        ? computeScrollThumb({ viewport: el.clientHeight, content: el.scrollHeight, position: el.scrollTop, trackLength: trackBottom - trackTop, minThumb: MIN_THUMB })
        : null;
      if (geom) {
        const style = record.vertical.style;
        style.left = left + 'px';
        style.top = (trackTop + geom.offset) + 'px';
        style.width = THUMB_SIZE + 'px';
        style.height = geom.length + 'px';
        record.vertical.classList.add('is-visible');
      } else {
        record.vertical.classList.remove('is-visible');
      }
    } else {
      record.vertical.classList.remove('is-visible');
    }

    if (axes.horizontal) {
      const top = rect.bottom - EDGE_INSET - THUMB_SIZE;
      const trackLeft = Math.max(rect.left + EDGE_INSET, clip.left + EDGE_INSET);
      const trackRight = Math.min(rect.right - EDGE_INSET, clip.right - EDGE_INSET);
      const inView = top + THUMB_SIZE > clip.top && top < clip.bottom && trackRight > trackLeft;
      const geom = inView
        ? computeScrollThumb({ viewport: el.clientWidth, content: el.scrollWidth, position: el.scrollLeft, trackLength: trackRight - trackLeft, minThumb: MIN_THUMB })
        : null;
      if (geom) {
        const style = record.horizontal.style;
        style.left = (trackLeft + geom.offset) + 'px';
        style.top = top + 'px';
        style.width = geom.length + 'px';
        style.height = THUMB_SIZE + 'px';
        record.horizontal.classList.add('is-visible');
      } else {
        record.horizontal.classList.remove('is-visible');
      }
    } else {
      record.horizontal.classList.remove('is-visible');
    }

    if (!el.isConnected && !record.vertical.classList.contains('is-visible') && !record.horizontal.classList.contains('is-visible')) {
      dropRecord(el, record);
    }
  }

  function showChain(target, refreshGeometry) {
    let el = target && target.nodeType === 1 ? target : (target && target.parentElement);
    const chain = [];
    while (el && el !== document.body && el !== document.documentElement) {
      if (axesOf(el)) chain.push(el);
      el = el.parentElement;
    }
    for (const node of chain) {
      const record = records.get(node);
      const visible = record && (record.vertical.classList.contains('is-visible') || record.horizontal.classList.contains('is-visible'));
      if (refreshGeometry || !visible) refresh(node);
    }
    if (chain.length) scheduleHide();
  }

  function scheduleHide() {
    if (hideTimer !== null) clearTimeout(hideTimer);
    hideTimer = setTimeout(hideAll, HIDE_DELAY_MS);
  }

  function hideAll() {
    hideTimer = null;
    for (const [el, record] of records) {
      record.vertical.classList.remove('is-visible');
      record.horizontal.classList.remove('is-visible');
      if (!el.isConnected) dropRecord(el, record);
    }
  }

  function onPointerMove(event) {
    showChain(event.target, false);
  }

  function onWheel(event) {
    showChain(event.target, true);
  }

  function onScroll(event) {
    const target = event.target;
    if (!target || target.nodeType !== 1) return;
    if (!axesOf(target)) return;
    refresh(target);
    scheduleHide();
  }

  function onResize() {
    for (const [el, record] of records) {
      if (!el.isConnected) {
        dropRecord(el, record);
        continue;
      }
      if (record.vertical.classList.contains('is-visible') || record.horizontal.classList.contains('is-visible')) refresh(el);
    }
  }

  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('wheel', onWheel, { passive: true });
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('resize', onResize);

  controller = {
    layer,
    refresh,
    hideAll,
    destroy() {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('wheel', onWheel);
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onResize);
      if (hideTimer !== null) clearTimeout(hideTimer);
      hideTimer = null;
      for (const [el, record] of records) dropRecord(el, record);
      if (layer.parentNode) layer.parentNode.removeChild(layer);
      controller = null;
    }
  };
  return controller;
}

export { computeScrollThumb, initCustomScrollbars };
