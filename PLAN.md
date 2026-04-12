# PLAN: Natural Language Customization for Gray-Scott Simulation

## 1. Overview

This plan outlines the steps to integrate natural language customization into the existing Gray-Scott reaction-diffusion simulation. The goal is to allow users to describe their desired visualization (e.g., "calm blue swirls," "chaotic red spots") using text input, and have the simulation dynamically update its parameters in real-time. This will leverage in-browser AI using `transformers.js` for natural language processing and the existing `ParamInterpolator` for smooth visual transitions.

**Target Worktree:** It is assumed that these changes will be applied to the worktree containing the Gray-Scott simulation, specifically the branch `ooo/orch_30daad282180` (or equivalent where the Gray-Scott code resides).

## 2. Prerequisites

*   A working Git environment with access to the target repository and worktree.
*   Node.js and npm (or yarn) installed.
*   The Gray-Scott reaction-diffusion simulation code must be present in the target worktree, specifically the files identified during the analysis:
    *   `src/components/gray-scott/GrayScottScene.tsx`
    *   `src/components/gray-scott/paramInterpolator.ts`
    *   `src/components/gray-scott/presets.ts`
    *   `src/components/gray-scott/displayShader.ts` (for palette control)
    *   `src/lib/easing.ts` (already imported by `paramInterpolator.ts`)

## 3. File Structure Changes

The following new files will be created:

*   `src/components/ui/NaturalLanguageInput.tsx`: React component for the text input UI.
*   `src/lib/nlpProcessor.ts`: Contains the `transformers.js` setup and the logic for mapping natural language to Gray-Scott parameters.

## 4. Step-by-step Implementation

### Step 4.1: Add `transformers.js` Dependency

Modify the `package.json` file in the target worktree to include `@xenova/transformers`.

**File:** `package.json`

**Change:** Add `"@xenova/transformers": "^2.17.0"` to the `dependencies` section.

```json
{
  "name": "vincentfrascello-homepage",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "lint": "next lint",
    "type-check": "tsc --noEmit"
  },
  "dependencies": {
    "@react-three/drei": "^10.7.7",
    "@react-three/fiber": "^9.5.0",
    "@types/react": "^19.2.14",
    "@types/react-dom": "^19.2.3",
    "@types/three": "^0.183.1",
    "next": "^16.2.3",
    "react": "^19.2.5",
    "react-dom": "^19.2.5",
    "three": "^0.183.2",
    "typescript": "^5.9.3",
    "vercel": "^50.42.0",
    "@xenova/transformers": "^2.17.0"  <-- ADD THIS LINE
  },
  "devDependencies": {
    "@tailwindcss/postcss": "^4.2.2",
    "@types/node": "^25.6.0",
    "postcss": "^8.5.9",
    "tailwindcss": "^4.2.2"
  }
}
```

**Action:** After modifying `package.json`, run `npm install` (or `yarn install`) in the target worktree's root directory to install the new dependency.

```bash
npm install
```

### Step 4.2: Create `NaturalLanguageInput.tsx` Component

Create a new React component file for the text input UI.

**File:** `src/components/ui/NaturalLanguageInput.tsx`

**Content:**

```typescript
"use client";

import React, { useState, useCallback, useRef, useEffect } from 'react';

interface NaturalLanguageInputProps {
  onInputSubmit: (text: string) => void;
  isVisible: boolean;
  onFadeOutComplete: () => void;
}

const NaturalLanguageInput: React.FC<NaturalLanguageInputProps> = ({
  onInputSubmit,
  isVisible,
  onFadeOutComplete,
}) => {
  const [inputValue, setInputValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const [isFadingOut, setIsFadingOut] = useState(false);

  useEffect(() => {
    if (isVisible && inputRef.current) {
      inputRef.current.focus();
      setIsFadingOut(false); // Ensure it's not fading out when becoming visible
    } else if (!isVisible && !isFadingOut) {
      // If it's supposed to be invisible but not yet fading out, start fading out
      setIsFadingOut(true);
    }
  }, [isVisible, isFadingOut]);

  const handleSubmit = useCallback(() => {
    if (inputValue.trim()) {
      onInputSubmit(inputValue.trim());
      setInputValue('');
      setIsFadingOut(true);
    } else {
      // If input is empty, just fade out
      setIsFadingOut(true);
    }
  }, [inputValue, onInputSubmit]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        handleSubmit();
      } else if (e.key === 'Escape') {
        setInputValue('');
        setIsFadingOut(true);
      }
    },
    [handleSubmit]
  );

  const handleBlur = useCallback(() => {
    handleSubmit(); // Submit or fade out on blur
  }, [handleSubmit]);

  const handleAnimationEnd = useCallback(() => {
    if (isFadingOut) {
      onFadeOutComplete();
    }
  }, [isFadingOut, onFadeOutComplete]);

  if (!isVisible && !isFadingOut) {
    return null; // Don't render if not visible and not fading out
  }

  return (
    <div
      className={`fixed inset-0 flex items-center justify-center p-4 transition-opacity duration-500 ease-in-out
        ${isVisible && !isFadingOut ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
      onAnimationEnd={handleAnimationEnd}
    >
      <input
        ref={inputRef}
        type="text"
        value={inputValue}
        onChange={(e) => setInputValue(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        className="w-full max-w-md p-3 text-lg text-white bg-black bg-opacity-70 border border-gray-600 rounded-lg shadow-lg
                   focus:outline-none focus:ring-2 focus:ring-blue-500"
        aria-label="Natural language visualization customization"
      />
    </div>
  );
};

export default NaturalLanguageInput;
```

### Step 4.3: Create `nlpProcessor.ts`

Create a new utility file to handle the NLP processing and parameter mapping.

**File:** `src/lib/nlpProcessor.ts`

**Content:**

```typescript
import { pipeline, env } from '@xenova/transformers';
import { GrayScottParams, presetToParams } from '../components/gray-scott/paramInterpolator';
import { GrayScottPreset, GRAY_SCOTT_PRESETS, getPresetById } from '../components/gray-scott/presets';
import { PALETTE_COUNT } from '../components/gray-scott/displayShader'; // Assuming PALETTE_COUNT is exported

// Disable local model downloads for now, as we'll rely on a specific remote model.
// env.allowLocalModels = false;
// env.use  = false; // Use WebGPU if available

// Use the Singleton pattern to enable lazy-loading of the pipeline.
// NOTE: The first call to `pipeline()` will download the model and tokenizer.
class NlpPipelineSingleton {
  static instance: any = null; // Using 'any' for now to avoid strict type issues with pipeline return type

  constructor() {
    // Private constructor to prevent direct instantiation
  }

  static async getInstance() {
    if (NlpPipelineSingleton.instance === null) {
      // Initialize the pipeline with a suitable model for text classification or zero-shot classification.
      // For a portfolio site, a small, fast model is preferred.
      // 'Xenova/distilbert-base-uncased-finetuned-sst-2-english' for sentiment analysis
      // 'Xenova/zero-shot-classifier-distilbert-base-uncased' for more flexible classification
      // Let's start with a zero-shot classifier for flexibility.
      NlpPipelineSingleton.instance = pipeline(
        'zero-shot-classification',
        'Xenova/distilbert-base-uncased-mnli' // A good general-purpose zero-shot model
      );
    }
    return NlpPipelineSingleton.instance;
  }
}

export interface GrayScottNLParams {
  targetParams: GrayScottParams;
  dt: number;
  stepsPerFrame: number;
  seedStrategy: GrayScottPreset['seedStrategy'];
  seedRadius: number;
  paletteIndex: number; // Assuming palette is controlled by an index
  durationMs?: number; // Optional duration for the transition
}

// Helper to clamp values within a range
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

// Default values for parameters if not explicitly set by NLP
const DEFAULT_DT = 1.0;
const DEFAULT_STEPS_PER_FRAME = 8;
const DEFAULT_SEED_STRATEGY: GrayScottPreset['seedStrategy'] = 'random';
const DEFAULT_SEED_RADIUS = 6;
const DEFAULT_PALETTE_INDEX = 0; // Assuming 0 is a valid default palette

/**
 * Processes natural language input and maps it to Gray-Scott simulation parameters.
 * @param text The natural language input from the user.
 * @returns A promise resolving to GrayScottNLParams or null if processing fails.
 */
export async function processNaturalLanguageInput(text: string): Promise<GrayScottNLParams | null> {
  try {
    const classifier = await NlpPipelineSingleton.getInstance();

    // --- 1. Try to match directly to a preset ---
    const lowerText = text.toLowerCase();
    for (const preset of GRAY_SCOTT_PRESETS) {
      if (lowerText.includes(preset.id) || lowerText.includes(preset.name.toLowerCase()) || lowerText.includes(preset.description.toLowerCase())) {
        console.log(`[NLP] Matched to preset: ${preset.name}`);
        return {
          targetParams: presetToParams(preset),
          dt: preset.dt,
          stepsPerFrame: preset.stepsPerFrame,
          seedStrategy: preset.seedStrategy,
          seedRadius: preset.seedRadius,
          paletteIndex: DEFAULT_PALETTE_INDEX, // Presets don't define palette, use default
          durationMs: 2000, // Default transition duration for presets
        };
      }
    }

    // --- 2. Use zero-shot classification for general descriptors ---
    // Define candidate labels for classification
    const candidateLabels = [
      'calm', 'chaotic', 'fast', 'slow', 'vibrant', 'muted',
      'red', 'blue', 'green', 'yellow', 'purple', 'orange',
      'stripes', 'spots', 'worms', 'maze', 'coral', 'mitosis', 'zebrafish',
      'dense', 'sparse', 'smooth', 'turbulent', 'organic', 'geometric',
    ];

    const output = await classifier(text, candidateLabels, { multi_label: true });
    console.log('[NLP] Zero-shot classification output:', output);

    let F = 0.0545; // Default F (from PRESET_CORAL)
    let k = 0.062;  // Default k (from PRESET_CORAL)
    let diffA = 0.2097; // Default Du
    let diffB = 0.1050; // Default Dv
    let dt = DEFAULT_DT;
    let stepsPerFrame = DEFAULT_STEPS_PER_FRAME;
    let seedStrategy = DEFAULT_SEED_STRATEGY;
    let seedRadius = DEFAULT_SEED_RADIUS;
    let paletteIndex = DEFAULT_PALETTE_INDEX;
    let durationMs = 1500; // Shorter duration for dynamic adjustments

    // Process classification results
    // Sort by score to apply the strongest influences first
    output.scores.forEach((score: number, index: number) => {
      const label = output.labels[index];
      if (score < 0.7) return; // Only consider labels with high confidence

      switch (label) {
        case 'calm':
          F = clamp(F - 0.01, 0.01, 0.10); // Lower F for calmer
          k = clamp(k + 0.005, 0.04, 0.07); // Higher k for calmer
          diffA = clamp(diffA + 0.05, 0.1, 0.3); // More diffusion
          diffB = clamp(diffB + 0.02, 0.05, 0.15);
          stepsPerFrame = clamp(stepsPerFrame - 2, 4, 16);
          durationMs = 2500;
          break;
        case 'chaotic':
          F = clamp(F + 0.01, 0.01, 0.10); // Higher F for chaotic
          k = clamp(k - 0.005, 0.04, 0.07); // Lower k for chaotic
          diffA = clamp(diffA - 0.05, 0.1, 0.3); // Less diffusion
          diffB = clamp(diffB - 0.02, 0.05, 0.15);
          stepsPerFrame = clamp(stepsPerFrame + 4, 4, 16);
          durationMs = 1000;
          break;
        case 'fast':
          dt = clamp(dt + 0.2, 0.5, 1.0);
          stepsPerFrame = clamp(stepsPerFrame + 4, 4, 16);
          durationMs = 800;
          break;
        case 'slow':
          dt = clamp(dt - 0.2, 0.5, 1.0);
          stepsPerFrame = clamp(stepsPerFrame - 2, 4, 16);
          durationMs = 3000;
          break;
        case 'vibrant':
          // This would typically map to a specific palette index or color transformation
          // For now, let's assume paletteIndex 1 is more vibrant
          paletteIndex = 1 % PALETTE_COUNT;
          break;
        case 'muted':
          // Assume paletteIndex 2 is more muted
          paletteIndex = 2 % PALETTE_COUNT;
          break;
        case 'red': paletteIndex = 0 % PALETTE_COUNT; break; // Example mapping to palette indices
        case 'blue': paletteIndex = 1 % PALETTE_COUNT; break;
        case 'green': paletteIndex = 2 % PALETTE_COUNT; break;
        case 'yellow': paletteIndex = 3 % PALETTE_COUNT; break;
        case 'purple': paletteIndex = 4 % PALETTE_COUNT; break;
        case 'orange': paletteIndex = 5 % PALETTE_COUNT; break;
        case 'stripes':
          F = clamp(F + 0.005, 0.01, 0.10);
          k = clamp(k - 0.002, 0.04, 0.07);
          break;
        case 'spots':
          F = clamp(F - 0.005, 0.01, 0.10);
          k = clamp(k + 0.002, 0.04, 0.07);
          break;
        case 'worms':
          F = clamp(F + 0.015, 0.01, 0.10);
          k = clamp(k - 0.001, 0.04, 0.07);
          break;
        case 'maze':
          F = clamp(F - 0.008, 0.01, 0.10);
          k = clamp(k - 0.003, 0.04, 0.07);
          break;
        case 'coral':
          F = clamp(F + 0.002, 0.01, 0.10);
          k = clamp(k + 0.001, 0.04, 0.07);
          break;
        case 'mitosis':
          F = clamp(F - 0.003, 0.01, 0.10);
          k = clamp(k + 0.001, 0.04, 0.07);
          break;
        case 'zebrafish':
          F = clamp(F - 0.007, 0.01, 0.10);
          k = clamp(k - 0.004, 0.04, 0.07);
          break;
        case 'dense':
          seedStrategy = 'grid';
          seedRadius = clamp(seedRadius + 2, 1, 10);
          break;
        case 'sparse':
          seedStrategy = 'random';
          seedRadius = clamp(seedRadius - 2, 1, 10);
          break;
        case 'smooth':
          diffA = clamp(diffA + 0.05, 0.1, 0.3);
          diffB = clamp(diffB + 0.02, 0.05, 0.15);
          break;
        case 'turbulent':
          diffA = clamp(diffA - 0.05, 0.1, 0.3);
          diffB = clamp(diffB - 0.02, 0.05, 0.15);
          break;
        case 'organic':
          seedStrategy = 'random';
          break;
        case 'geometric':
          seedStrategy = 'grid';
          break;
      }
    });

    // Ensure F+k stability constraint
    if (F + k > 0.17) {
      console.warn(`[NLP] F+k (${(F + k).toFixed(3)}) exceeds stability limit. Adjusting k.`);
      k = clamp(0.17 - F - 0.001, 0.04, 0.07); // Adjust k to bring it back into stable range
    }

    return {
      targetParams: { F, k, diffA, diffB },
      dt,
      stepsPerFrame,
      seedStrategy,
      seedRadius,
      paletteIndex,
      durationMs,
    };

  } catch (error) {
    console.error('Error processing natural language input:', error);
    return null;
  }
}
```

### Step 4.4: Modify `GrayScottScene.tsx`

This is the core integration step. `GrayScottScene.tsx` will be modified to:
1.  Import `NaturalLanguageInput` and `processNaturalLanguageInput`.
2.  Manage the visibility state of the input field.
3.  Handle clicks on the canvas to show the input field.
4.  Call `processNaturalLanguageInput` when text is submitted.
5.  Update the simulation parameters and palette based on the NLP output.

**File:** `src/components/gray-scott/GrayScottScene.tsx`

**Changes:**

**1. Imports:** Add the following imports at the top of the file:

```typescript
import NaturalLanguageInput from "@/components/ui/NaturalLanguageInput";
import { processNaturalLanguageInput, GrayScottNLParams } from "@/lib/nlpProcessor";
```

**2. State for Input Visibility:** Add a new state variable within the `GrayScottScene` component:

```typescript
export function GrayScottScene() {
  // ... existing refs and states ...
  const [isInputVisible, setIsInputVisible] = useState(false); // <-- ADD THIS LINE
  // ... rest of the component ...
}
```

**3. Handle Canvas Click to Show Input:**
Modify the `handlePointerDown` function to also toggle `isInputVisible` when the canvas is clicked, but only if it's not already visible. We'll also add a separate `handleCanvasClick` for clarity, which will be attached to the `GrayScottCanvas` component.

Find the `handlePointerDown` function:

```typescript
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      // Left-click (button === 0) injects chemical V — seeds new pattern growth.
      // Right-click (button === 2) is reserved for erase/disturb (handled separately).
      if (e.button !== 0) return;

      // ... existing logic ...
```

Add a new `handleCanvasClick` function:

```typescript
  // ... existing callbacks ...

  const handleCanvasClick = useCallback(() => {
    // Only show input if it's not already visible
    if (!isInputVisible) {
      setIsInputVisible(true);
    }
  }, [isInputVisible]);
```

**4. Handle Natural Language Input Submission:**
Create a new callback function `handleNaturalLanguageSubmit` that will be passed to `NaturalLanguageInput`. This function will call `processNaturalLanguageInput` and then update the simulation.

```typescript
  // ... existing callbacks ...

  const handleNaturalLanguageSubmit = useCallback(async (text: string) => {
    setIsInputVisible(false); // Hide input immediately
    const nlpResult = await processNaturalLanguageInput(text);

    if (nlpResult) {
      const { targetParams, dt, stepsPerFrame, seedStrategy, seedRadius, paletteIndex, durationMs } = nlpResult;

      const interp = interpolatorRef.current;
      if (interp) {
        interp.setTarget(targetParams, durationMs);
      }

      // Update other parameters directly
      presetRef.current = {
        ...presetRef.current, // Keep existing preset ID/name/description
        F: targetParams.F,
        k: targetParams.k,
        Du: targetParams.diffA, // Map diffA back to Du
        Dv: targetParams.diffB, // Map diffB back to Dv
        dt: dt,
        stepsPerFrame: stepsPerFrame,
        seedStrategy: seedStrategy,
        seedRadius: seedRadius,
      };

      // Update palette
      if (paletteIndex !== undefined && paletteIndex !== paletteRef.current) {
        fromPaletteRef.current = paletteRef.current;
        paletteRef.current = paletteIndex as PaletteIndex;
        paletteBlendElapsedRef.current = 0;
        paletteBlendIdleRef.current = false;
        notifyPaletteChange(paletteIndex);
      }

      // Reset first frame flag to trigger warmup if parameters changed significantly
      firstFrameRef.current = true;
      lastFrameTimeRef.current = 0; // Reset adaptive governor
    }
  }, []); // Add dependencies as needed, e.g., [interpolatorRef, presetRef, paletteRef, firstFrameRef, lastFrameTimeRef]
```
**Note on dependencies for `handleNaturalLanguageSubmit`:** The `useCallback` dependencies list should include all values from the outer scope that are used inside the callback and can change between renders. For refs (`interpolatorRef`, `presetRef`, etc.), they are stable, so they don't need to be in the dependency array. `paletteRef`, `firstFrameRef`, `lastFrameTimeRef` are also refs. So, the dependency array can remain empty `[]` for now, assuming `notifyPaletteChange` is stable.

**5. Handle Input Fade Out Complete:**
Create a callback for when the `NaturalLanguageInput` finishes fading out.

```typescript
  // ... existing callbacks ...

  const handleInputFadeOutComplete = useCallback(() => {
    // This callback is triggered when the CSS transition for fading out completes.
    // We don't need to do anything specific here other than potentially logging.
    if (process.env.NODE_ENV === "development") {
      console.log("[GrayScott] NaturalLanguageInput fade out complete.");
    }
  }, []);
```

**6. Render `NaturalLanguageInput` Component:**
Add the `NaturalLanguageInput` component to the JSX return of `GrayScottScene`. Place it after `GrayScottCanvas` and `MicIndicator`.

Find the `return` statement:

```typescript
  return (
    <>
      <GrayScottCanvas
        ref={canvasHandleRef}
        onReady={handleReady}
        onResize={handleResize}
        onUnsupported={handleUnsupported}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContextMenu}
      />
      {/* Mic-active badge — visible only when stream is live */}
      <MicIndicator micState={mic.state} />
    </>
  );
```

Modify it to include `NaturalLanguageInput` and attach `handleCanvasClick` to `GrayScottCanvas`:

```typescript
  return (
    <>
      <GrayScottCanvas
        ref={canvasHandleRef}
        onReady={handleReady}
        onResize={handleResize}
        onUnsupported={handleUnsupported}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContextMenu}
        onClick={handleCanvasClick} {/* ADD THIS LINE */}
      />
      {/* Mic-active badge — visible only when stream is live */}
      <MicIndicator micState={mic.state} />

      {/* Natural Language Input */}
      <NaturalLanguageInput
        onInputSubmit={handleNaturalLanguageSubmit}
        isVisible={isInputVisible}
        onFadeOutComplete={handleInputFadeOutComplete}
      />
    </>
  );
```

**7. Adjust `handlePointerDown` to prevent showing input if already visible:**
The `handlePointerDown` function should not trigger the input visibility if it's already visible, as this would interfere with typing. The `handleCanvasClick` will manage showing the input.

Find the `handlePointerDown` function and ensure it doesn't interfere with `isInputVisible`:

```typescript
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      // ... existing logic ...

      // If input is visible, don't process pointer down for simulation interaction
      // This allows the input field to handle its own blur/submit
      if (isInputVisible) { // <-- ADD THIS CHECK
        return;             // <-- ADD THIS CHECK
      }                   // <-- ADD THIS CHECK

      // ... rest of handlePointerDown logic ...
    },
    [stampSeed, mic, computeMouseBiasedParams, isInputVisible] // <-- ADD isInputVisible to dependencies
  );
```

### Step 4.5: Update `displayShader.ts` (Optional but Recommended)

The `nlpProcessor.ts` assumes `PALETTE_COUNT` is exported from `displayShader.ts`. Ensure this is the case.

**File:** `src/components/gray-scott/displayShader.ts`

**Change:** Ensure `PALETTE_COUNT` is exported. If it's not, add `export` to its definition.

```typescript
// ... existing code ...

export const PALETTE_COUNT = 3; // Example: ensure this is exported

// ... rest of the file ...
```

## 5. Testing and Verification

1.  **Run the application:** Start the Next.js development server (`npm run dev`).
2.  **Verify Input UI:**
    *   Click anywhere on the Gray-Scott canvas. The text input field should fade in slowly.
    *   Type some text.
    *   Press `Enter` or click outside the field. The field should fade out slowly.
3.  **Verify NLP and Simulation Update:**
    *   Enter terms like "coral," "spots," "maze," "worms." The simulation should transition to the corresponding preset.
    *   Enter descriptive terms like "calm blue swirls," "chaotic red patterns," "fast green stripes." Observe if the simulation parameters (F, k, Du, Dv, dt, stepsPerFrame) and palette change accordingly.
    *   Test edge cases and ambiguous inputs to see how the NLP model and mapping logic respond.
    *   Monitor the browser console for any `[NLP]` logs or warnings about stability.

## 6. Future Enhancements (Beyond this plan)

*   **More Sophisticated NLP:** Fine-tune a custom model for Gray-Scott parameters or use more advanced `transformers.js` capabilities (e.g., question-answering, text generation to suggest patterns).
*   **Visual Feedback:** Provide subtle visual cues (e.g., a small loading spinner) while the NLP model is processing.
*   **Error Handling UI:** Display user-friendly messages for unrecognized commands or processing errors.
*   **Parameter Sliders/Controls:** Allow users to fine-tune parameters after NLP-driven changes.
*   **Save/Share Patterns:** Implement functionality to save or share generated patterns (e.g., by encoding parameters in the URL).
*   **Palette Customization:** Allow natural language to define custom color gradients beyond predefined palettes.
*   **Seed Strategy Customization:** Allow natural language to influence `seedStrategy` and `seedRadius` more dynamically.

This `PLAN.md` should provide all the necessary information for another agent to implement the natural language customization feature.
