// Build against the upstream single-file decoder. No runtime imports or
// heap. Each WASM instance owns a bounded history for exactly one socket.
#define ZSTD_DEPS_MALLOC
#define ZSTD_malloc(size) NULL
#define ZSTD_calloc(n,size) NULL
#define ZSTD_free(ptr) ((void)0)
#include "zstddeclib-in.c"

enum { max_chunk = 65536 };
static unsigned char input[max_chunk], output[max_chunk+1];
static _Alignas(8) unsigned char workspace[384 * 1024];
static ZSTD_DStream *stream;

__attribute__((export_name("src"))) void *src(void) { return input; }
__attribute__((export_name("dst"))) void *dst(void) { return output; }
__attribute__((export_name("reset"))) int reset(void) {
    if (!stream) {
        if (ZSTD_estimateDStreamSize(max_chunk) > sizeof workspace) return 0;
        stream = ZSTD_initStaticDStream(workspace, sizeof workspace);
    }
    if (!stream || ZSTD_isError(ZSTD_initDStream(stream))) return 0;
    return !ZSTD_isError(ZSTD_DCtx_setParameter(stream, ZSTD_d_windowLogMax, 16));
}

__attribute__((export_name("decode"))) int decode(unsigned size, unsigned expected) {
    if (!stream || !size || size > max_chunk || !expected || expected > max_chunk) return 0;
    ZSTD_inBuffer in = {input, size, 0};
    // One spare byte distinguishes a complete flush from an overflowing
    // block. Do not release bytes to Ghostty until all checks succeed.
    ZSTD_outBuffer out = {output, expected + 1, 0};
    size_t rc = ZSTD_decompressStream(stream, &out, &in);
    return !ZSTD_isError(rc) && rc != 0 && in.pos == size && out.pos == expected
        && ZSTD_nextInputType(stream) == ZSTDnit_blockHeader;
}
