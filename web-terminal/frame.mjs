// The terminal model consumes output independently. Only drawing is coalesced.
// Read the latest bounds and model inside draw; never queue raw output here.
export function createFrameRenderer(draw, host = window) {
    const doc = host.document;
    let dirty = false;
    let disposed = false;
    let frame = null;

    function visible() {
        return !doc.hidden && doc.documentElement.getAttribute('data-amber-active') !== 'false';
    }

    function render(time) {
        frame = null;
        if (disposed || !visible()) return;
        dirty = false;
        draw(time);
    }

    function invalidate() {
        if (disposed || dirty) return;
        dirty = true;
        schedule();
    }

    function schedule() {
        if (disposed) return;
        if (!visible()) {
            if (frame !== null) host.cancelAnimationFrame(frame);
            frame = null;
        } else if (dirty && frame === null) {
            frame = host.requestAnimationFrame(render);
        }
    }

    // In Amber the host publishes one measured viewport per frame.
    // Standalone browsers use their own resize event.
    function onResize() {
        if (!doc.documentElement.hasAttribute('data-amber-active')) invalidate();
    }

    const listeners = [
        [host, 'amber:active', schedule],
        [doc, 'visibilitychange', schedule],
        [host, 'amber:viewport', invalidate],
        [host, 'resize', onResize],
    ];
    for (const [target, type, handler] of listeners) target.addEventListener(type, handler);
    invalidate();
    return {
        invalidate,
        dispose() {
            disposed = true;
            if (frame !== null) host.cancelAnimationFrame(frame);
            frame = null;
            for (const [target, type, handler] of listeners) target.removeEventListener(type, handler);
        },
    };
}
