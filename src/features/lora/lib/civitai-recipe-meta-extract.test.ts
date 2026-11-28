import { describe, expect, it } from 'vitest'

import {
  extractComfyWorkflowLoras,
  extractMetaHashLoras,
  parsePromptLoraTags,
} from './civitai-recipe-meta-extract'

describe('parsePromptLoraTags', () => {
  it('parses standard, dual-weight, lbw, leading-dot, and lyco tags', () => {
    const raw =
      '<lora:style_a:0.8>, <lora:dual_w:0.7:0.5>, <lora:block_w:1:lbw=OUTD>, <lora:dot_w:.65>, <lora:neg_w:-.4>, <lyco:my_locon:0.9>, <LORA:ANI/path/sub_name.safetensors:0.75>'
    expect(parsePromptLoraTags(raw)).toEqual([
      { name: 'style_a', weight: 0.8 },
      { name: 'dual_w', weight: 0.7 },
      { name: 'block_w', weight: 1 },
      { name: 'dot_w', weight: 0.65 },
      { name: 'neg_w', weight: -0.4 },
      { name: 'my_locon', weight: 0.9 },
      { name: 'sub_name', weight: 0.75 },
    ])
  })
})

describe('extractMetaHashLoras', () => {
  it('extracts LORA/LYCO entries from meta.hashes, Lora hashes, and Lora_N fields', () => {
    const result = extractMetaHashLoras({
      hashes: {
        model: '38694ed21a',
        'LORA:细节\\aniam\\光影\\bakav3-000012.safetensors': '7715e3cb75',
        'LYCO:styles/my_locon.safetensors': 'AABBCCDDEE',
      },
      'Lora hashes': 'legacy_style: 1122334455, bakav3-000012: 7715e3cb75',
      'Lora_0 Model name': 'indexed_lora.safetensors',
      'Lora_0 Model hash': '9988776655',
      'Lora_0 Strength model': 0.65,
      'Lora_1 Model name': 'zero_lora.safetensors',
      'Lora_1 Model hash': '0011223344',
      'Lora_1 Strength model': 0,
    })

    expect(result).toEqual([
      { name: 'bakav3-000012', hash: '7715e3cb75' },
      { name: 'my_locon', hash: 'aabbccddee' },
      { name: 'legacy_style', hash: '1122334455' },
      { name: 'indexed_lora', hash: '9988776655', weight: 0.65 },
    ])
  })
})

describe('extractComfyWorkflowLoras', () => {
  it('extracts only active and reachable LoRAs across common ComfyUI loader nodes', () => {
    const comfy = {
      prompt: {
        '1': { class_type: 'CheckpointLoaderSimple', inputs: {} },
        '10': {
          class_type: 'Power Lora Loader (rgthree)',
          inputs: {
            lora_1: {
              on: false,
              lora: 'disabled_rgthree.safetensors',
              strength: 1,
            },
            lora_2: {
              on: true,
              lora: 'Anima\\kibro\\kibro_anima_multires_v1-000040.safetensors',
              strength: 0.85,
            },
            model: ['1', 0],
          },
        },
        '11': {
          class_type: 'LoraLoaderModelOnly',
          inputs: {
            lora_name: 'detail_slider.safetensors',
            strength_model: 0.4,
            model: ['10', 0],
          },
        },
        '12': {
          class_type: 'DonutLoRAStack',
          inputs: {
            switch_1: 'Off',
            lora_name_1: 'off_donut.safetensors',
            model_weight_1: 0.9,
            switch_2: 'On',
            lora_name_2: 'on_donut.safetensors',
            model_weight_2: 0.7,
            model: ['11', 0],
          },
        },
        '13': {
          class_type: 'DenoMultiLoraLoader',
          inputs: {
            enabled_1: true,
            lora_1: 'deno_active.safetensors',
            model_strength_1: 0.6,
            enabled_2: false,
            lora_2: 'deno_disabled.safetensors',
            model_strength_2: 0.5,
            model: ['12', 0],
          },
        },
        '14': {
          class_type: 'Lora Loader (LoraManager)',
          inputs: {
            text: '<lora:lm_style_a:0.5> <lora:lm_style_b:0.35>',
            model: ['13', 0],
          },
        },
        '20': {
          class_type: 'KSampler',
          inputs: { model: ['14', 0] },
        },
        // Disconnected orphan node — must NOT be extracted.
        '99': {
          class_type: 'LoraLoader',
          inputs: {
            lora_name: 'orphan_unused.safetensors',
            strength_model: 1,
            model: ['1', 0],
          },
        },
      },
    }

    expect(extractComfyWorkflowLoras({ comfy })).toEqual([
      { name: 'kibro_anima_multires_v1-000040', weight: 0.85 },
      { name: 'detail_slider', weight: 0.4 },
      { name: 'on_donut', weight: 0.7 },
      { name: 'deno_active', weight: 0.6 },
      { name: 'lm_style_a', weight: 0.5 },
      { name: 'lm_style_b', weight: 0.35 },
    ])
  })

  it('parses stringified meta.comfy and respects easy loraStack num_loras', () => {
    const comfy = JSON.stringify({
      prompt: {
        '1': {
          class_type: 'easy loraStack',
          inputs: {
            num_loras: 1,
            lora_1_name: 'kept_easy.safetensors',
            lora_1_strength: 0.8,
            lora_2_name: 'over_num_easy.safetensors',
            lora_2_strength: 0.5,
          },
        },
      },
    })
    expect(extractComfyWorkflowLoras({ comfy })).toEqual([
      { name: 'kept_easy', weight: 0.8 },
    ])
  })
})
