// Only evaluated in a terminal's top-level document. No native JS bridge.
(() => {
    const nativeSurface = document.querySelector('meta[name="amber-surface"][content="terminal-v1"]');
    if (!nativeSurface && !document.querySelector('meta[name="ovis-dictionaries"]')) return;
    if (window.__amberSurfaceV1) return window.__amberSurfaceV1(true);

    const root = document.documentElement;
    const viewport = window.visualViewport;
    let foreground = true;
    let active = false;
    let frame = null;
    let lastWidth = 0, lastHeight = 0;
    let legacyFix;

    // Legacy adaptation stays local to Ovis. Probe only with a measurable viewport.
    function needsLegacyFix() {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;height:100dvh';
        document.body.append(probe);
        const broken = probe.getBoundingClientRect().height === 0;
        probe.remove();
        return broken;
    }

    function render() {
        frame = null;
        if (!active) return;
        const width = viewport?.width || innerWidth;
        const height = viewport?.height || innerHeight;
        if (!(width > 0 && height > 0)) return;
        const w = Math.round(width * 100) / 100;
        const h = Math.round(height * 100) / 100;
        if (nativeSurface) {
            if (w === lastWidth && h === lastHeight) return;
            lastWidth = w;
            lastHeight = h;
            root.style.setProperty('--amber-width', w + 'px');
            root.style.setProperty('--amber-height', h + 'px');
            window.dispatchEvent(new CustomEvent('amber:viewport', {detail: {width: w, height: h}}));
            return;
        }
        if (legacyFix === undefined) {
            legacyFix = needsLegacyFix();
            if (legacyFix) {
                new MutationObserver(() => {
                    if (active && root.style.getPropertyValue('--app-height') !== lastHeight) schedule();
                }).observe(root, {attributes: true, attributeFilter: ['style']});
            }
        }
        if (legacyFix) {
            lastHeight = h.toFixed(2) + 'px';
            if (root.style.getPropertyValue('--app-height') !== lastHeight) {
                root.style.setProperty('--app-height', lastHeight);
            }
        }
    }

    function schedule() {
        if (active && frame === null) frame = requestAnimationFrame(render);
    }

    function sync() {
        const next = foreground && !document.hidden;
        if (next !== active) {
            active = next;
            if (!active && frame !== null) {
                cancelAnimationFrame(frame);
                frame = null;
            }
            if (nativeSurface) {
                root.setAttribute('data-amber-active', String(active));
                window.dispatchEvent(new CustomEvent('amber:active', {detail: {active}}));
            }
        }
        schedule();
    }

    window.__amberSurfaceV1 = visible => { foreground = visible; sync(); };
    window.addEventListener('resize', schedule);
    viewport?.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', sync);
    if (!nativeSurface) document.addEventListener('focusin', schedule);
    sync();
})();
