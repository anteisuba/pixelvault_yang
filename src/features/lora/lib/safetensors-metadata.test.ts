import { describe, expect, it } from 'vitest'

import {
  inspectLocalSafetensorsFile,
  parseSafetensorsHeader,
  readSafetensorsHeaderLength,
  SAFETENSORS_HEADER_LENGTH_BYTES,
} from './safetensors-metadata'

function buildSafetensorsBytes(
  headerObj: Record<string, unknown>,
  payloadBytes = 16,
): Uint8Array<ArrayBuffer> {
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj))
  const buffer = new ArrayBuffer(
    SAFETENSORS_HEADER_LENGTH_BYTES + headerBytes.byteLength + payloadBytes,
  )
  const out = new Uint8Array(buffer)
  const view = new DataView(buffer)
  view.setUint32(0, headerBytes.byteLength, true)
  view.setUint32(4, 0, true)
  out.set(headerBytes, SAFETENSORS_HEADER_LENGTH_BYTES)
  return out
}

describe('safetensors-metadata', () => {
  it('reads kohya/sd-scripts metadata for an Illustrious SDXL LoRA', () => {
    const bytes = buildSafetensorsBytes({
      __metadata__: {
        ss_output_name: 'my_char_il_v1',
        ss_sd_model_name: 'waiIllustriousSDXL_v150.safetensors',
        ss_base_model_version: 'sdxl_base_v1-0',
        ss_network_dim: '32',
        ss_network_alpha: '16',
        ss_network_module: 'networks.lora',
        ss_tag_frequency: JSON.stringify({
          '10_char': {
            '1girl': 40,
            solo: 38,
            mychar_trigger: 40,
            'blue hair': 35,
          },
        }),
      },
      'lora_unet_down_blocks_0.lora_down.weight': {
        dtype: 'BF16',
        shape: [32, 320],
        data_offsets: [0, 16],
      },
    })

    const headerLen = readSafetensorsHeaderLength(bytes, bytes.byteLength)
    const header = bytes.subarray(8, 8 + headerLen)
    const meta = parseSafetensorsHeader(
      header,
      bytes.byteLength,
      'fallback.safetensors',
    )

    expect(meta).toMatchObject({
      suggestedName: 'my_char_il_v1',
      suggestedBaseModel: 'Illustrious',
      suggestedTriggerWord: 'mychar_trigger',
      networkDim: 32,
      networkAlpha: 16,
      networkModule: 'networks.lora',
      tensorCount: 1,
    })
  })

  it('prefers modelspec title/architecture/trigger_phrase for Anima DiT LoRAs', async () => {
    const bytes = buildSafetensorsBytes({
      __metadata__: {
        'modelspec.title': 'Anima Watercolor Style',
        'modelspec.architecture': 'circlestone-labs/Anima',
        'modelspec.trigger_phrase': 'anima_wc',
      },
      'diffusion_model.blocks.0.attn.q.lora_A.weight': {
        dtype: 'BF16',
        shape: [16, 2048],
        data_offsets: [0, 16],
      },
    })

    const blob = new Blob([bytes]) as Blob & { name?: string }
    blob.name = 'ignored.safetensors'
    const meta = await inspectLocalSafetensorsFile(blob)

    expect(meta).toMatchObject({
      suggestedName: 'Anima Watercolor Style',
      suggestedBaseModel: 'Anima',
      suggestedTriggerWord: 'anima_wc',
      tensorCount: 1,
    })
  })

  it('infers SDXL / FLUX from tensor keys when metadata is stripped', () => {
    const sdxlBytes = buildSafetensorsBytes({
      'lora_te2_text_model_encoder_layers_0.lora_down.weight': {
        dtype: 'F16',
        shape: [16, 1280],
        data_offsets: [0, 16],
      },
    })
    const sdxlLen = readSafetensorsHeaderLength(sdxlBytes, sdxlBytes.byteLength)
    expect(
      parseSafetensorsHeader(
        sdxlBytes.subarray(8, 8 + sdxlLen),
        sdxlBytes.byteLength,
        'my_style.safetensors',
      ),
    ).toMatchObject({
      suggestedName: 'my_style',
      suggestedBaseModel: 'SDXL 1.0',
    })

    const fluxBytes = buildSafetensorsBytes({
      'transformer.single_transformer_blocks.0.proj_out.lora_A.weight': {
        dtype: 'BF16',
        shape: [16, 3072],
        data_offsets: [0, 16],
      },
    })
    const fluxLen = readSafetensorsHeaderLength(fluxBytes, fluxBytes.byteLength)
    expect(
      parseSafetensorsHeader(
        fluxBytes.subarray(8, 8 + fluxLen),
        fluxBytes.byteLength,
      ).suggestedBaseModel,
    ).toBe('Flux.1 D')
  })

  it('rejects non-safetensors files, truncated headers, and out-of-bounds tensor offsets', () => {
    // PNG magic bytes
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
    ])
    expect(() => readSafetensorsHeaderLength(png, png.byteLength)).toThrow()

    // Empty header with no tensors
    const emptyTensors = buildSafetensorsBytes({ __metadata__: { a: 'b' } })
    const emptyLen = readSafetensorsHeaderLength(
      emptyTensors,
      emptyTensors.byteLength,
    )
    expect(() =>
      parseSafetensorsHeader(
        emptyTensors.subarray(8, 8 + emptyLen),
        emptyTensors.byteLength,
      ),
    ).toThrow(/no tensors/i)

    // Tensor offset exceeds actual payload length
    const badOffsets = buildSafetensorsBytes(
      {
        weight: { dtype: 'F16', shape: [4], data_offsets: [0, 9999] },
      },
      16,
    )
    const badLen = readSafetensorsHeaderLength(
      badOffsets,
      badOffsets.byteLength,
    )
    expect(() =>
      parseSafetensorsHeader(
        badOffsets.subarray(8, 8 + badLen),
        badOffsets.byteLength,
      ),
    ).toThrow(/Corrupted tensor offsets/i)
  })
})
