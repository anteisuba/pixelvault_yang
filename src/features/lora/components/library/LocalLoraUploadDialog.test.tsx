import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { SAFETENSORS_HEADER_LENGTH_BYTES } from '@/features/lora/lib/safetensors-metadata'
import { uploadLocalLoraWeightAPI } from '@/lib/api-client/lora-assets'
import type { LoraAssetRecord } from '@/types'

import { LocalLoraUploadDialog } from './LocalLoraUploadDialog'

vi.mock('next-intl', () => ({
  useTranslations:
    (ns?: string) => (key: string, values?: Record<string, unknown>) =>
      values
        ? `${ns ?? ''}:${key}:${JSON.stringify(values)}`
        : `${ns ?? ''}:${key}`,
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

vi.mock('@/lib/api-client/lora-assets', () => ({
  uploadLocalLoraWeightAPI: vi.fn(),
}))

const mockUploadAPI = vi.mocked(uploadLocalLoraWeightAPI)

function createMockSafetensorsFile(
  filename: string,
  headerObj: Record<string, unknown>,
  payloadBytes = 16,
): File {
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj))
  const out = new Uint8Array(
    SAFETENSORS_HEADER_LENGTH_BYTES + headerBytes.byteLength + payloadBytes,
  )
  const view = new DataView(out.buffer)
  view.setUint32(0, headerBytes.byteLength, true)
  view.setUint32(4, 0, true)
  out.set(headerBytes, SAFETENSORS_HEADER_LENGTH_BYTES)
  const file = new File([out], filename, { type: 'application/octet-stream' })
  // jsdom's Blob.slice().arrayBuffer() can be missing depending on version;
  // patch arrayBuffer on sliced blobs so client-side header inspection runs faithfully.
  const origSlice = file.slice.bind(file)
  file.slice = (start?: number, end?: number, contentType?: string) => {
    const sliced = origSlice(start, end, contentType)
    const from = start ?? 0
    const to = end ?? out.byteLength
    const sliceBytes = out.slice(from, to)
    Object.defineProperty(sliced, 'arrayBuffer', {
      value: async () => sliceBytes.buffer,
    })
    return sliced
  }
  return file
}

describe('LocalLoraUploadDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('inspects a local .safetensors file, auto-fills metadata, and submits through uploadLocalLoraWeightAPI', async () => {
    const uploadedAsset: LoraAssetRecord = {
      id: 'asset-1',
      styleCode: 'pv-c-my-anima-1a2b',
      name: 'My Anima OC',
      source: 'trained',
      type: 'subject',
      baseModelFamily: 'Anima',
      provider: 'local',
      triggerWord: 'anima_oc',
      loraUrl: 'https://cdn.test/lora-weights/u1/1.safetensors',
      coverImageUrl: null,
      previewImageUrls: [],
      defaultScale: 1,
      isPublic: false,
      isOwn: true,
      createdAt: '2026-11-29T00:00:00.000Z',
    }
    mockUploadAPI.mockResolvedValue({ success: true, data: uploadedAsset })

    const onUploaded = vi.fn()
    const onOpenChange = vi.fn()

    render(
      <LocalLoraUploadDialog
        open
        onOpenChange={onOpenChange}
        onUploaded={onUploaded}
      />,
    )

    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    const file = createMockSafetensorsFile('my_anima_oc.safetensors', {
      __metadata__: {
        'modelspec.title': 'My Anima OC',
        'modelspec.architecture': 'circlestone-labs/Anima',
        'modelspec.trigger_phrase': 'anima_oc',
        ss_network_dim: '32',
      },
      'diffusion_model.blocks.0.lora_A.weight': {
        dtype: 'BF16',
        shape: [32, 2048],
        data_offsets: [0, 16],
      },
    })

    fireEvent.change(fileInput, { target: { files: [file] } })

    const nameInput = await screen.findByDisplayValue('My Anima OC')
    expect(nameInput).toBeTruthy()
    expect(screen.getByDisplayValue('anima_oc')).toBeTruthy()
    expect(
      screen.getByText(/LoraWorkbench.localUpload:detectedBase/),
    ).toBeTruthy()

    const submitButton = screen.getByRole('button', {
      name: 'LoraWorkbench.localUpload:submit',
    })
    fireEvent.click(submitButton)

    await waitFor(() => {
      expect(mockUploadAPI).toHaveBeenCalledWith(
        expect.objectContaining({
          file,
          name: 'My Anima OC',
          baseModelFamily: 'Anima',
          triggerWord: 'anima_oc',
          type: 'subject',
        }),
      )
    })
    expect(onUploaded).toHaveBeenCalledWith(uploadedAsset)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('rejects non-.safetensors files before attempting any upload', async () => {
    render(
      <LocalLoraUploadDialog
        open
        onOpenChange={vi.fn()}
        onUploaded={vi.fn()}
      />,
    )

    const fileInput = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement
    const badFile = new File(['hello'], 'model.ckpt', {
      type: 'application/octet-stream',
    })
    fireEvent.change(fileInput, { target: { files: [badFile] } })

    expect(
      await screen.findByText('LoraWorkbench.localUpload:errorOnlySafetensors'),
    ).toBeTruthy()
    expect(mockUploadAPI).not.toHaveBeenCalled()
  })
})
