import { mkdir } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_MODEL = 'onnx-community/Qwen3-VL-2B-Instruct-ONNX';
const CAPTION_TASK = '<MORE_DETAILED_CAPTION>';
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const ALT_TEXT_PROMPT = 'Write one factual sentence of alt text for this ebook image, up to 35 words. ' +
  'Describe who or what is in the main scene, what they are doing, and any animals or objects directly involved. Look for smaller figures alongside the main subjects. ' +
  'Skip minor clothing details, decorative text, borders, and insets. If the image mainly contains a chart, diagram, map, or text, describe its visible message. ' +
  'Use general terms for unclear details. Return only the description.';

let captionerPromise = null;
let loadedModelId = '';
let loadingModelId = '';
let loadError = '';
let inferenceQueue = Promise.resolve();

function modelCacheDir() {
  const base = process.env.PLATFORM_DATA_DIR || fileURLToPath(new URL('../.local/', import.meta.url));
  return path.join(base, 'models');
}

function getModelId(override) {
  const raw = String(override || process.env.LOCAL_ALT_MODEL || DEFAULT_MODEL).trim();
  return /^[a-zA-Z0-9._/-]+$/.test(raw) && !raw.includes('..') ? raw : DEFAULT_MODEL;
}

export function isLocalModelLoaded() {
  return Boolean(loadedModelId);
}

export function getLocalModelStatus(override) {
  return {
    model: getModelId(override),
    loaded: Boolean(loadedModelId && loadedModelId === getModelId(override)),
    loading: Boolean(captionerPromise && !loadedModelId),
    lastError: loadError || null,
  };
}

async function getCaptioner(modelId) {
  if (captionerPromise && (loadedModelId === modelId || loadingModelId === modelId)) return captionerPromise;
  if (captionerPromise) {
    const previous = await captionerPromise.catch(() => null);
    await previous?.dispose?.();
    captionerPromise = null;
    loadedModelId = '';
  }
  if (!captionerPromise) {
    loadError = '';
    loadingModelId = modelId;
    captionerPromise = (async () => {
      const cacheDir = modelCacheDir();
      await mkdir(cacheDir, { recursive: true });
      const { pipeline, env, Florence2ForConditionalGeneration, AutoModelForImageTextToText, AutoProcessor, StoppingCriteria } = await import('@huggingface/transformers');
      env.cacheDir = cacheDir;
      env.allowLocalModels = true;
      env.allowRemoteModels = true;
      class StopDescription extends StoppingCriteria {
        constructor(signal, tokenizer, promptLength = 0) {
          super();
          this.signal = signal;
          this.tokenizer = tokenizer;
          this.promptLength = promptLength;
        }

        _call(sequences) {
          return sequences.map(sequence => {
            if (this.signal?.aborted) return true;
            if (!this.tokenizer) return false;
            const text = this.tokenizer.decode(sequence.slice(this.promptLength), { skip_special_tokens: true });
            // Wait for a complete word in the following sentence so a partial token or abbreviation does not end the caption.
            if (!/[.!?…][”"')\]]*\s+\S+\s/u.test(text)) return false;
            const parts = sentences.segment(text.trim())[Symbol.iterator]();
            parts.next();
            return !parts.next().done;
          });
        }
      }
      let captioner;
      if (/qwen3-vl/i.test(modelId)) {
        const processor = await AutoProcessor.from_pretrained(modelId);
        const model = await AutoModelForImageTextToText.from_pretrained(modelId, {
          device: 'cpu', dtype: 'q4', session_options: { intraOpNumThreads: Math.min(4, availableParallelism()) },
        });
        const prompt = processor.apply_chat_template([{ role: 'user', content: [
          { type: 'image' }, { type: 'text', text: ALT_TEXT_PROMPT },
        ] }], { add_generation_prompt: true });
        captioner = {
          async describe(image, signal) {
            const scale = Math.min(1, 640 / Math.max(image.width, image.height));
            const width = Math.max(1, Math.round(image.width * scale));
            const height = Math.max(1, Math.round(image.height * scale));
            const resized = scale < 1 ? await image.resize(width, height) : image;
            // Keep extreme aspect ratios within the processor's limit without stretching the image.
            const padding = Math.ceil(Math.max(width, height) / 199);
            const inputImage = await resized.pad([0, Math.max(0, padding - width), 0, Math.max(0, padding - height)]);
            const input = await processor(prompt, inputImage);
            signal?.throwIfAborted();
            const promptLength = input.input_ids.dims.at(-1);
            const output = await model.generate({
              ...input, max_new_tokens: 56, do_sample: false, repetition_penalty: 1.08,
              stopping_criteria: new StopDescription(signal, processor.tokenizer, promptLength),
            });
            const generated = output.slice(null, [promptLength, null]);
            const [text] = processor.batch_decode(generated, { skip_special_tokens: true });
            // Keep the primary description if the model continues past the requested sentence.
            return sentences.segment(text.trim())[Symbol.iterator]().next().value?.segment || text;
          },
          dispose: () => model.dispose(),
        };
      } else if (/florence-2/i.test(modelId)) {
        const processor = await AutoProcessor.from_pretrained(modelId);
        const model = await Florence2ForConditionalGeneration.from_pretrained(modelId, { dtype: 'q8' });
        const prompt = processor.tokenizer(processor.construct_prompts(CAPTION_TASK));
        captioner = {
          async describe(image, signal) {
            const vision = await processor(image);
            signal?.throwIfAborted();
            const tokens = await model.generate({
              ...vision, ...prompt, max_new_tokens: 64, num_beams: 1, do_sample: false,
              stopping_criteria: signal && new StopDescription(signal),
            });
            const [decoded] = processor.batch_decode(tokens, { skip_special_tokens: false });
            const text = processor.post_process_generation(decoded, CAPTION_TASK, image.size)[CAPTION_TASK];
            // End on a complete sentence when the model reaches its token limit.
            return text.match(/^.{1,280}[.!?](?=\s|$)/s)?.[0] || text;
          },
          dispose: () => model.dispose(),
        };
      } else {
        let pipe;
        try {
          pipe = await pipeline('image-to-text', modelId, { dtype: 'q8' });
        } catch {
          pipe = await pipeline('image-to-text', modelId);
        }
        captioner = {
          async describe(image, signal) {
            const output = await pipe(image, {
              max_new_tokens: 80, do_sample: false, num_beams: 3,
              stopping_criteria: signal && new StopDescription(signal),
            });
            const result = Array.isArray(output) ? output[0] : output;
            return result?.generated_text;
          },
          dispose: () => pipe.dispose(),
        };
      }
      loadedModelId = modelId;
      loadingModelId = '';
      return captioner;
    })().catch(err => {
      loadError = err?.message || 'Failed to load local captioning model.';
      captionerPromise = null;
      loadedModelId = '';
      loadingModelId = '';
      throw err;
    });
  }
  return captionerPromise;
}

function sanitizeCaption(raw) {
  let out = String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\barafed\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
  out = out.replace(/^alt text:\s*/i, '').replace(/^(an? )?(image|picture|photo|illustration) of\s+/i, '');
  if (out.length > 0) out = out[0].toUpperCase() + out.slice(1);
  if (out && !/[.!?…]$/.test(out)) out += '.';
  if (out.length > 520) out = out.slice(0, 517).replace(/\s+\S*$/, '') + '…';
  return out;
}

/**
 * Generates an unlimited, local, offline-capable image description via Transformers.js.
 * Inference calls are serialized so concurrent requests stay memory-safe on CPU servers.
 */
export function describeImageLocally(bytes, mimeType, { model, signal } = {}) {
  const modelId = getModelId(model);
  const job = inferenceQueue.catch(() => {}).then(async () => {
    signal?.throwIfAborted();
    const { RawImage } = await import('@huggingface/transformers');
    const captioner = await getCaptioner(modelId);
    signal?.throwIfAborted();
    const blob = new Blob([bytes], { type: mimeType });
    const rawImage = await RawImage.fromBlob(blob);
    signal?.throwIfAborted();
    const description = await captioner.describe(rawImage, signal);
    signal?.throwIfAborted();
    const cleaned = sanitizeCaption(description);
    if (!cleaned) throw new Error('Local model returned an empty description.');
    return { alt: cleaned, model: modelId };
  });
  inferenceQueue = job;
  return job;
}
