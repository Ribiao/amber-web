// Appended to src/terminal/c/terminal.zig in the pinned ghostty-web build.
// Read the same absolute screen rows used by the selection layer, including
// scrollback. Hyperlink IDs are page-local and must never escape as handles.
pub export fn amber_link_at(ptr: ?*anyopaque, row: u32, col: u32, dst: ?[*]u8, capacity: usize) usize {
    const wrapper: *const TerminalWrapper = @ptrCast(@alignCast(ptr orelse return 0));
    const pages = &wrapper.terminal.screens.active.pages;
    if (row >= pages.total_rows or col >= pages.cols) return 0;
    var ref = pages.getCell(.{ .screen = .{ .y = row, .x = @intCast(col) } }) orelse return 0;
    if (ref.cell.wide == .spacer_tail and col > 0) {
        ref = pages.getCell(.{ .screen = .{ .y = row, .x = @intCast(col - 1) } }) orelse return 0;
    }
    if (!ref.cell.hyperlink) return 0;
    const page = &ref.node.data;
    const id = page.lookupHyperlink(ref.cell) orelse return 0;
    const link = page.hyperlink_set.get(page.memory, id);
    const uri = link.uri.slice(page.memory);
    if (dst) |out| {
        if (capacity >= uri.len) @memcpy(out[0..uri.len], uri);
    }
    return uri.len;
}

pub export fn amber_row_continues(ptr: ?*anyopaque, row: u32) bool {
    const wrapper: *const TerminalWrapper = @ptrCast(@alignCast(ptr orelse return false));
    const pages = &wrapper.terminal.screens.active.pages;
    if (row >= pages.total_rows) return false;
    const ref = pages.getCell(.{ .screen = .{ .y = row } }) orelse return false;
    return ref.row.wrap_continuation;
}

// scrollback_length alone loses the distance scrolled when a full page
// is recycled during the same write that appends one or more lines.
pub export fn amber_history_evicted(ptr: ?*anyopaque) u32 {
    const wrapper: *const TerminalWrapper = @ptrCast(@alignCast(ptr orelse return 0));
    return wrapper.terminal.screens.active.pages.amber_evicted;
}
