import type {
  ExecutionEnv,
  WorkerAudioRunContext,
  WorkerModel3DRunContext,
  WorkerVideoRunContext,
} from '../index'
import { storableMimeTypeOr } from '../../../../src/lib/storable-mime'
import { buildR2PublicUrl, R2_OBJECT_CACHE_CONTROL } from './image-io'

/**
 * 写进 R2 的内容。响应带长度就直接流过去：长片整个读进内存会顶到 Worker 的 128 MB
 * 上限。没带长度（或长度是压缩后的）时 R2 不收流，只能先读完。
 */
async function readArtifactBody(
  response: Response,
): Promise<ReadableStream | ArrayBuffer> {
  const { body, headers } = response
  return body &&
    headers.has('content-length') &&
    !headers.has('content-encoding')
    ? body
    : response.arrayBuffer()
}

export async function downloadAndUploadModel3DArtifact(
  env: ExecutionEnv,
  context: WorkerModel3DRunContext,
  artifactUrl: string,
  mimeType: string,
): Promise<{ artifactUrl: string; glbR2Key: string }> {
  const response = await fetch(artifactUrl)
  if (!response.ok) {
    throw new Error(
      `3D artifact download failed with status ${response.status}`,
    )
  }

  const glbR2Key = `3d/${context.runId}/model.glb`

  await env.GENERATION_BUCKET.put(glbR2Key, await readArtifactBody(response), {
    httpMetadata: {
      contentType: storableMimeTypeOr(mimeType, 'model/gltf-binary'),
      cacheControl: R2_OBJECT_CACHE_CONTROL,
    },
  })

  return {
    artifactUrl: `${env.R2_PUBLIC_URL}/${glbR2Key}`,
    glbR2Key,
  }
}

export async function downloadAndUploadAudioArtifact(
  env: ExecutionEnv,
  context: WorkerAudioRunContext,
  artifactUrl: string,
  mimeType: string,
): Promise<{ artifactUrl: string; audioR2Key: string }> {
  const response = await fetch(artifactUrl)
  if (!response.ok) {
    throw new Error(
      `Audio artifact download failed with status ${response.status}`,
    )
  }

  const outputFormat = context.providerInput.format ?? 'wav'
  const audioR2Key =
    context.providerInput.outputStorageKey ??
    `generations/worker/audio/${context.runId}/output.${outputFormat}`

  await env.GENERATION_BUCKET.put(
    audioR2Key,
    await readArtifactBody(response),
    {
      httpMetadata: {
        contentType: storableMimeTypeOr(mimeType, 'audio/mpeg'),
        cacheControl: R2_OBJECT_CACHE_CONTROL,
      },
    },
  )

  return {
    artifactUrl: buildR2PublicUrl(env, audioR2Key),
    audioR2Key,
  }
}

export async function downloadAndUploadVideoArtifact(
  env: ExecutionEnv,
  context: WorkerVideoRunContext,
  artifactUrl: string,
  mimeType: string,
  fetchHeaders?: Record<string, string>,
): Promise<{ artifactUrl: string; videoR2Key: string }> {
  return downloadAndUploadVideoArtifactToKey(
    env,
    artifactUrl,
    mimeType,
    context.providerInput.outputStorageKey ??
      `generations/worker/video/${context.runId}/output.mp4`,
    fetchHeaders,
  )
}

export async function downloadAndUploadVideoArtifactToKey(
  env: ExecutionEnv,
  artifactUrl: string,
  mimeType: string,
  videoR2Key: string,
  fetchHeaders?: Record<string, string>,
): Promise<{ artifactUrl: string; videoR2Key: string }> {
  let response = await fetch(artifactUrl, {
    headers: fetchHeaders,
    ...(fetchHeaders ? { redirect: 'manual' as const } : {}),
  })
  if (fetchHeaders && response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location')
    if (!location) throw new Error('Video download redirect has no location.')
    const target = new URL(location, artifactUrl)
    if (target.protocol !== 'https:') {
      throw new Error('Video download redirect requires HTTPS.')
    }
    await response.body?.cancel()
    // Google may redirect to a signed media URL. It needs no API key; custom
    // x-goog-api-key headers are otherwise forwarded by fetch across origins.
    response = await fetch(target.toString())
  }
  if (!response.ok) {
    throw new Error(
      `Video artifact download failed with status ${response.status}`,
    )
  }

  await env.GENERATION_BUCKET.put(
    videoR2Key,
    await readArtifactBody(response),
    {
      httpMetadata: {
        contentType: storableMimeTypeOr(mimeType, 'video/mp4'),
        cacheControl: R2_OBJECT_CACHE_CONTROL,
      },
    },
  )

  return {
    artifactUrl: buildR2PublicUrl(env, videoR2Key),
    videoR2Key,
  }
}
