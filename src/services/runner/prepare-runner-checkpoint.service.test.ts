/**
 * 真分级逻辑 + 真 Civitai 解析；只假网络（`fetch`）：Civitai 版本接口按 id / hash 回登记的版本。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  deriveRunnerCheckpointFilename,
  prepareOnDemandRunnerCheckpoint,
  prepareRunnerCheckpoint,
  RunnerCheckpointError,
} from './prepare-runner-checkpoint.service'

interface CheckpointVersion {
  modelVersionId: number
  name: string
  baseModel: string
  downloadUrl: string
  sizeKB: number | null
  fileHashAutoV3: string | null
  sha256: string | null
  modelName?: string
  fileName?: string
}

const VERSIONS_API = 'https://civitai.com/api/v1/model-versions/'
let published: Map<string, CheckpointVersion>
let requested: string[]

/** Civitai 上能查到这一版底模（按版本 id，或按某个文件 hash）。 */
function civitaiHas(version: CheckpointVersion, hash?: string) {
  published.set(String(version.modelVersionId), version)
  if (hash) published.set(`by-hash/${hash.toLowerCase()}`, version)
}

function versionPayload(v: CheckpointVersion) {
  return {
    id: v.modelVersionId,
    name: v.name,
    baseModel: v.baseModel,
    model: { name: v.modelName ?? 'checkpoint', type: 'Checkpoint' },
    files: [
      {
        type: 'Model',
        primary: true,
        ...(v.fileName ? { name: v.fileName } : {}),
        downloadUrl: v.downloadUrl,
        ...(v.sizeKB != null ? { sizeKB: v.sizeKB } : {}),
        hashes: {
          ...(v.fileHashAutoV3 ? { AutoV3: v.fileHashAutoV3 } : {}),
          ...(v.sha256 ? { SHA256: v.sha256.toUpperCase() } : {}),
        },
      },
    ],
  }
}

beforeEach(() => {
  published = new Map()
  requested = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: URL | string) => {
      const url = String(input)
      requested.push(url)
      const version = url.startsWith(VERSIONS_API)
        ? published.get(url.slice(VERSIONS_API.length))
        : undefined
      return version
        ? Response.json(versionPayload(version))
        : new Response('not found', { status: 404 })
    }),
  )
})

afterEach(() => vi.unstubAllGlobals())

describe('prepareRunnerCheckpoint', () => {
  it('prepares the exact uploaded checkpoint from its hash', async () => {
    civitaiHas(
      {
        modelVersionId: 2944197,
        name: 'v4.0',
        baseModel: 'Illustrious',
        downloadUrl: 'https://civitai.com/api/download/models/2944197',
        sizeKB: 6000000,
        fileHashAutoV3: 'ca3f57183417',
        sha256:
          '29d5281e0adba1cf2dc8795e9016d3bf6e8c06b71630492b49468b7be8411bdf',
      },
      '29d5281e0a',
    )
    const result = await prepareRunnerCheckpoint({
      checkpointHash: '29d5281e0a',
      loraBaseModel: 'Illustrious',
    })
    expect(result).toEqual({
      approximate: false,
      runnerCheckpoint: {
        filename: 'civitai-ckpt-2944197.safetensors',
        downloadUrl: 'https://civitai.com/api/download/models/2944197',
        // Civitai 公布的 SHA-256 透传给 fork，落盘前核对。
        sha256:
          '29d5281e0adba1cf2dc8795e9016d3bf6e8c06b71630492b49468b7be8411bdf',
      },
    })
  })
  it('T1: resolvable + supported architecture → exact checkpoint download spec', async () => {
    civitaiHas({
      modelVersionId: 597138,
      name: 'v5.0.0',
      baseModel: 'SDXL 1.0',
      downloadUrl: 'https://civitai.com/api/download/models/597138',
      sizeKB: 6944000,
      fileHashAutoV3: 'abc',
      sha256: null,
    })

    const res = await prepareRunnerCheckpoint({ checkpointVersionId: 597138 })

    expect(res).toEqual({
      runnerCheckpoint: {
        filename: 'civitai-ckpt-597138.safetensors',
        downloadUrl: 'https://civitai.com/api/download/models/597138',
        // 597138 正好是清单里的 Anima Pencil-XL：照它的默认出。
        defaultsCheckpointId: 'animaPencilXL_v500',
      },
      approximate: false,
    })
  })

  it('T1: source checkpoint is the selected pre-baked one → no second download', async () => {
    civitaiHas({
      modelVersionId: 2167369,
      name: 'v15.0',
      baseModel: 'Illustrious',
      downloadUrl: 'https://civitai.com/api/download/models/2167369',
      sizeKB: 6900000,
      fileHashAutoV3: 'abc',
      sha256: null,
    })

    const res = await prepareRunnerCheckpoint({
      checkpointVersionId: 2167369,
      externalModelId: 'waiIllustriousSDXL_v150',
    })

    expect(res).toEqual({ approximate: false })
  })

  it('T2: exact checkpoint unresolvable but name is a supported family → approximate', async () => {
    const res = await prepareRunnerCheckpoint({
      checkpointVersionId: 1,
      checkpointName: 'BSSANIRLANIMASemi_v10',
    })

    expect(res).toEqual({ approximate: true })
  })

  it('T3: resolves to an unsupported architecture → throws RunnerCheckpointError', async () => {
    civitaiHas({
      modelVersionId: 2,
      name: 'x',
      baseModel: 'Flux.1 D',
      downloadUrl: 'https://civitai.com/api/download/models/2',
      sizeKB: null,
      fileHashAutoV3: null,
      sha256: null,
    })

    await expect(
      prepareRunnerCheckpoint({ checkpointVersionId: 2, checkpointName: 'x' }),
    ).rejects.toBeInstanceOf(RunnerCheckpointError)
  })

  it('T1 DiT (Krea 2 / Z-Image): resolvable checkpoint targets diffusion_models', async () => {
    civitaiHas({
      modelVersionId: 41001,
      name: 'krea2-v1',
      baseModel: 'Krea 2',
      downloadUrl: 'https://civitai.com/api/download/models/41001',
      sizeKB: 8000000,
      fileHashAutoV3: 'abc',
      sha256: null,
    })
    civitaiHas({
      modelVersionId: 41002,
      name: 'zimage-v1',
      baseModel: 'ZImageTurbo',
      downloadUrl: 'https://civitai.com/api/download/models/41002',
      sizeKB: 8000000,
      fileHashAutoV3: 'def',
      sha256: null,
    })

    const krea = await prepareRunnerCheckpoint({ checkpointVersionId: 41001 })
    expect(krea).toEqual({
      runnerCheckpoint: {
        filename: 'civitai-ckpt-41001.safetensors',
        downloadUrl: 'https://civitai.com/api/download/models/41001',
        targetDir: 'diffusion_models',
      },
      approximate: false,
    })

    const zimage = await prepareRunnerCheckpoint({ checkpointVersionId: 41002 })
    expect(zimage).toEqual({
      runnerCheckpoint: {
        filename: 'civitai-ckpt-41002.safetensors',
        downloadUrl: 'https://civitai.com/api/download/models/41002',
        targetDir: 'diffusion_models',
      },
      approximate: false,
    })
  })

  it('T3: no reference resolvable / classifiable → throws', async () => {
    await expect(
      prepareRunnerCheckpoint({ checkpointName: 'Qwen Image Base' }),
    ).rejects.toBeInstanceOf(RunnerCheckpointError)
  })

  it('T2 MOSS Image: unsupported private checkpoint classified as MOSS Image → approximate', async () => {
    const res = await prepareRunnerCheckpoint({
      checkpointName: 'MOSS Image Base',
    })
    expect(res).toEqual({ approximate: true })
  })

  it('T2 Anima: loraBaseModel "Anima" (DiT) + private checkpoint → approximate (anima-base default)', async () => {
    // 心月狐：精确底模私有下不到 → 用 anima-base 默认档近似（Worker 按 manifest 走 DiT 图）。
    const res = await prepareRunnerCheckpoint({
      checkpointName: 'BSSANIRLANIMASemi_v10',
      loraBaseModel: 'Anima',
    })
    expect(res).toEqual({ approximate: true })
  })

  it('T1 Anima: resolvable DiT checkpoint → download spec targets diffusion_models; a turbo version borrows the Turbo defaults', async () => {
    civitaiHas({
      modelVersionId: 3108589,
      name: 'turbo-v1.0',
      baseModel: 'Anima',
      downloadUrl: 'https://civitai.com/api/download/models/3108589',
      sizeKB: 3900000,
      fileHashAutoV3: 'abc',
      sha256: null,
    })
    const res = await prepareRunnerCheckpoint({ checkpointVersionId: 3108589 })
    expect(res).toEqual({
      runnerCheckpoint: {
        filename: 'civitai-ckpt-3108589.safetensors',
        downloadUrl: 'https://civitai.com/api/download/models/3108589',
        targetDir: 'diffusion_models',
        defaultsCheckpointId: 'animaTurbo_v11',
      },
      approximate: false,
    })
  })

  it('T1 Anima: an unlisted non-turbo DiT version keeps the Anima defaults (no borrowed id)', async () => {
    civitaiHas({
      modelVersionId: 9999999,
      name: 'base-v1.0',
      baseModel: 'Anima',
      downloadUrl: 'https://civitai.com/api/download/models/9999999',
      sizeKB: 3900000,
      fileHashAutoV3: 'abc',
      sha256: null,
    })
    const res = await prepareRunnerCheckpoint({ checkpointVersionId: 9999999 })
    expect(res.runnerCheckpoint?.defaultsCheckpointId).toBeUndefined()
  })

  // StarSigilArt 来源图：底模 ChenkinNoob-XL Rectified-Flow，按 eps 采样出了一团青色噪点。
  it('T1: a Rectified-Flow SDXL checkpoint carries its prediction type to the Worker', async () => {
    civitaiHas({
      modelVersionId: 2753273,
      name: 'v0.3',
      baseModel: 'NoobAI',
      modelName: 'ChenkinNoob-XL Rectified-Flow',
      fileName: 'ChenkinNoob-XL-v0.3-Rectified-Flow.safetensors',
      downloadUrl: 'https://civitai.com/api/download/models/2753273',
      sizeKB: 6775000,
      fileHashAutoV3: null,
      sha256: null,
    })
    const res = await prepareRunnerCheckpoint({
      checkpointVersionId: 2753273,
      loraBaseModel: 'NoobAI',
    })
    expect(res).toEqual({
      approximate: false,
      runnerCheckpoint: {
        filename: 'civitai-ckpt-2753273.safetensors',
        downloadUrl: 'https://civitai.com/api/download/models/2753273',
        predictionType: 'flow',
      },
    })
  })

  it('T1: a v-pred SDXL checkpoint is flagged; DiT checkpoints never are', async () => {
    civitaiHas({
      modelVersionId: 2546750,
      name: '1.2.4',
      baseModel: 'NoobAI',
      modelName: 'Hikari Noob v-pred',
      downloadUrl: 'https://civitai.com/api/download/models/2546750',
      sizeKB: null,
      fileHashAutoV3: null,
      sha256: null,
    })
    civitaiHas({
      modelVersionId: 8888888,
      name: 'rf-test',
      baseModel: 'Anima',
      modelName: 'Some Anima RF',
      downloadUrl: 'https://civitai.com/api/download/models/8888888',
      sizeKB: null,
      fileHashAutoV3: null,
      sha256: null,
    })
    const vpred = await prepareRunnerCheckpoint({
      checkpointVersionId: 2546750,
    })
    expect(vpred.runnerCheckpoint?.predictionType).toBe('v_prediction')
    const dit = await prepareRunnerCheckpoint({ checkpointVersionId: 8888888 })
    expect(dit.runnerCheckpoint?.targetDir).toBe('diffusion_models')
    expect(dit.runnerCheckpoint?.predictionType).toBeUndefined()
  })
})

describe('prepareOnDemandRunnerCheckpoint', () => {
  it('builds a fetch spec for a not-preloaded manifest checkpoint', async () => {
    civitaiHas({
      modelVersionId: 3262295,
      name: 'v5.0',
      baseModel: 'Illustrious',
      downloadUrl: 'https://civitai.com/api/download/models/3262295',
      sizeKB: 6775430,
      fileHashAutoV3: 'abc',
      sha256:
        'e1e2890ef5469c227fda31a289e336c9338a54ff4f8d751cf98b2fa3c7244fb3',
    })

    const spec = await prepareOnDemandRunnerCheckpoint(
      'rinFlanimeIllustrious_v50',
    )

    expect(requested).toEqual([`${VERSIONS_API}3262295`])
    expect(spec).toEqual({
      filename: 'civitai-ckpt-3262295.safetensors',
      downloadUrl: 'https://civitai.com/api/download/models/3262295',
      sha256:
        'e1e2890ef5469c227fda31a289e336c9338a54ff4f8d751cf98b2fa3c7244fb3',
      defaultsCheckpointId: 'rinFlanimeIllustrious_v50',
    })
  })

  it('leaves pre-baked checkpoints alone', async () => {
    expect(
      await prepareOnDemandRunnerCheckpoint('waiIllustriousSDXL_v150'),
    ).toBeUndefined()
    expect(requested).toEqual([])
  })

  it('fails loudly when the download link cannot be resolved', async () => {
    await expect(
      prepareOnDemandRunnerCheckpoint('rinFlanimeIllustrious_v50'),
    ).rejects.toBeInstanceOf(RunnerCheckpointError)
  })
})

describe('deriveRunnerCheckpointFilename', () => {
  it('is deterministic and ckpt-prefixed (distinct from lora filenames)', () => {
    expect(deriveRunnerCheckpointFilename(597138)).toBe(
      'civitai-ckpt-597138.safetensors',
    )
  })
})
