// Browser and Node share this adapter. No imports, URLs, WASI or background process.
export async function wasmRuntime(bytes) {
  const module = await WebAssembly.compile(bytes)
  if (WebAssembly.Module.imports(module).length) throw Error('unexpected_wasm_import')
  const wasm = (await WebAssembly.instantiate(module)).exports
  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let closed = false

  function handle(command) {
    if (closed) throw Error('runtime_closed')
    const data = encoder.encode(JSON.stringify(command))
    const input = wasm.guidekit_input(data.length)
    if (!input) return { ok: false, error: 'oversize' }
    new Uint8Array(wasm.memory.buffer, input, data.length).set(data)
    const output = wasm.guidekit_handle()
    // Rust allocations may have grown memory. Do not reuse the previous ArrayBuffer.
    const result = new Uint8Array(wasm.memory.buffer, output, wasm.guidekit_output_len())
    return JSON.parse(decoder.decode(result))
  }
  return {
    handle,
    async send(command) {
      const response = handle(command)
      if (!response.ok) throw Error(response.error)
      return response.state ?? response.journal
    },
    close() {
      closed = true
    },
  }
}
