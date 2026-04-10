/**
 * GLSL shader code for organic blob deformation based on mouse proximity.
 *
 * The vertex shader displaces vertices based on:
 * 1. Simplex noise for ambient organic movement
 * 2. Mouse proximity — vertices bulge/ripple when mouse is near
 * 3. Ripple waves that propagate outward from the mouse contact point
 * 4. Multiple noise octaves for organic, non-uniform deformation
 *
 * The fragment shader creates a translucent, glass-like appearance with
 * Fresnel-based edge glow and iridescent color shifts.
 */

export const deformationVertexShader = /* glsl */ `
  uniform float uTime;
  uniform vec3 uMouseWorld;
  uniform float uMouseVelocity;
  uniform float uMouseInfluence;
  uniform float uDeformStrength;
  uniform float uRippleSpeed;
  uniform float uRippleDecay;
  uniform vec2 uResolution; // Physical pixel resolution for resolution-aware effects

  varying vec3 vNormal;
  varying vec3 vWorldPosition;
  varying float vDisplacement;
  varying float vMouseDist;
  varying vec3 vViewDirection;

  //
  // Simplex 3D noise (compact GLSL implementation)
  //
  vec4 permute(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

  float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);

    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);

    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;

    i = mod(i, 289.0);
    vec4 p = permute(permute(permute(
      i.z + vec4(0.0, i1.z, i2.z, 1.0))
      + i.y + vec4(0.0, i1.y, i2.y, 1.0))
      + i.x + vec4(0.0, i1.x, i2.x, 1.0));

    float n_ = 1.0 / 7.0;
    vec3 ns = n_ * D.wyz - D.xzx;

    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);

    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);

    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);

    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));

    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);

    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x;
    p1 *= norm.y;
    p2 *= norm.z;
    p3 *= norm.w;

    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }

  // Fractal Brownian Motion for layered noise
  float fbm(vec3 p, float time) {
    float value = 0.0;
    float amplitude = 0.5;
    float frequency = 1.0;

    // 4 octaves for rich, organic detail
    for (int i = 0; i < 4; i++) {
      value += amplitude * snoise(p * frequency + time * 0.3);
      frequency *= 2.1;
      amplitude *= 0.45;
    }
    return value;
  }

  // Ripple function: concentric waves from a point
  float ripple(float dist, float time, float speed, float decay) {
    float wave = sin(dist * 8.0 - time * speed) * 0.5 + 0.5;
    float falloff = exp(-dist * decay);
    return wave * falloff;
  }

  void main() {
    vec3 pos = position;
    vec3 norm = normal;

    // --- Ambient organic deformation ---
    float slowTime = uTime * 0.4;
    float ambientNoise = fbm(pos * 1.2, slowTime);
    float ambientDisplacement = ambientNoise * 0.15;

    // --- Mouse proximity deformation ---
    float mouseDist = distance(pos, uMouseWorld);
    float mouseRadius = 2.5; // Influence radius
    float mouseProximity = smoothstep(mouseRadius, 0.0, mouseDist);

    // Bulge toward mouse — vertices push outward when mouse is near
    float bulgeStrength = mouseProximity * uDeformStrength * uMouseInfluence;

    // Directional push: vertices nearest to mouse push outward along their normal
    vec3 toMouse = normalize(uMouseWorld - pos);
    float facingMouse = max(dot(norm, toMouse), 0.0);
    float directionalBulge = facingMouse * mouseProximity * uDeformStrength * 0.5 * uMouseInfluence;

    // --- Ripple waves from mouse contact ---
    float rippleEffect = ripple(mouseDist, uTime, uRippleSpeed, uRippleDecay);
    float rippleDisplacement = rippleEffect * mouseProximity * 0.3 * uMouseInfluence;

    // --- Velocity-reactive deformation ---
    // Faster mouse movement = more turbulent deformation
    float velocityNoise = snoise(pos * 3.0 + uTime * 2.0) * uMouseVelocity * mouseProximity * 0.4;

    // --- Secondary ripple layer (offset phase for complexity) ---
    float ripple2 = ripple(mouseDist * 1.3, uTime * 1.2 + 1.5, uRippleSpeed * 0.7, uRippleDecay * 1.2);
    float secondaryRipple = ripple2 * mouseProximity * 0.15 * uMouseInfluence;

    // --- High-frequency surface detail near mouse ---
    float detailNoise = snoise(pos * 5.0 + uTime * 1.5) * mouseProximity * 0.08 * uMouseInfluence;

    // --- Combine all displacements ---
    float totalDisplacement = ambientDisplacement
      + bulgeStrength
      + directionalBulge
      + rippleDisplacement
      + velocityNoise
      + secondaryRipple
      + detailNoise;

    // Apply displacement along the vertex normal
    pos += norm * totalDisplacement;

    // --- Compute deformed normal (for lighting) ---
    // Use single-octave snoise gradient for performance (avoids 6x fBm = 24 noise calls)
    // This gives a good approximation of the surface perturbation for Fresnel/lighting
    float eps = 0.02;
    float nx = snoise((position + vec3(eps, 0.0, 0.0)) * 1.2 + slowTime * 0.3)
             - snoise((position - vec3(eps, 0.0, 0.0)) * 1.2 + slowTime * 0.3);
    float ny = snoise((position + vec3(0.0, eps, 0.0)) * 1.2 + slowTime * 0.3)
             - snoise((position - vec3(0.0, eps, 0.0)) * 1.2 + slowTime * 0.3);
    float nz = snoise((position + vec3(0.0, 0.0, eps)) * 1.2 + slowTime * 0.3)
             - snoise((position - vec3(0.0, 0.0, eps)) * 1.2 + slowTime * 0.3);
    vec3 noiseGradient = vec3(nx, ny, nz) / (2.0 * eps);

    // Also perturb normals based on mouse proximity for enhanced ripple visibility
    vec3 mouseNormalPerturb = vec3(0.0);
    if (mouseProximity > 0.01) {
      float rippleNormal = cos(mouseDist * 8.0 - uTime * uRippleSpeed) * mouseProximity * 0.3;
      mouseNormalPerturb = toMouse * rippleNormal * uMouseInfluence;
    }

    vec3 deformedNormal = normalize(norm - noiseGradient * 0.3 + mouseNormalPerturb);

    // Pass to fragment shader
    vNormal = normalize(normalMatrix * deformedNormal);
    vWorldPosition = (modelMatrix * vec4(pos, 1.0)).xyz;
    vDisplacement = totalDisplacement;
    vMouseDist = mouseDist;
    vViewDirection = normalize(cameraPosition - vWorldPosition);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

export const deformationFragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uMouseInfluence;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorC;
  uniform float uOpacity;
  uniform float uFresnelPower;
  uniform float uFresnelIntensity;
  uniform vec2 uResolution; // Physical pixel resolution for resolution-aware effects

  // ── Soap-bubble iridescence (AC 11a) ────────────────────────────────────────
  // Per-blob hue seed (radians, 0–2π). Each blob gets a unique offset derived
  // from its ID via the golden angle, producing maximally-spread rainbow hues
  // across the blob population.
  uniform float uIridescentHue;

  // ── Velocity-driven hue animation (AC 11b) ───────────────────────────────────
  // Blob speed in world units/s, normalised to [0, 1] before upload.
  // Fast-moving blobs sweep through more hue variation per second.
  uniform float uVelocitySpeed;

  // ── Parallax sheen rotation (AC 11c) ─────────────────────────────────────────
  // Angle (radians) derived each frame from the blob's NDC screen position and
  // the current gravity / gyroscope direction.  Rotates the effective "virtual
  // light source" used for the thin-film NdotL calculation, so the coloured
  // highlight band sweeps around the surface as the blob moves or the device
  // tilts — producing the parallax "viewing angle changes" effect.
  uniform float uSheenAngle;

  varying vec3 vNormal;
  varying vec3 vWorldPosition;
  varying float vDisplacement;
  varying float vMouseDist;
  varying vec3 vViewDirection;

  //
  // Procedural environment — generates soft, ethereal "world" colors
  // from a ray direction, simulating what refracted/reflected light
  // would see passing through or bouncing off the blob surface.
  // Layered sinusoidal gradients + animated caustics create living depth.
  //
  vec3 sampleEnvironment(vec3 dir, float time) {
    // Vertical gradient: warm highlights above, cool depth below
    float y = dir.y * 0.5 + 0.5;

    vec3 top = vec3(0.93, 0.91, 0.97);    // Misty lavender
    vec3 mid = vec3(0.86, 0.89, 0.96);    // Soft periwinkle
    vec3 bot = vec3(0.81, 0.84, 0.93);    // Cool slate blue

    vec3 env = mix(bot, mid, smoothstep(0.0, 0.45, y));
    env = mix(env, top, smoothstep(0.45, 1.0, y));

    // Animated caustic-like light patterns (dancing inside glass)
    float c1 = sin(dir.x * 6.0 + dir.z * 4.0 + time * 0.7) * 0.5 + 0.5;
    float c2 = sin(dir.y * 8.0 - dir.x * 3.0 + time * 0.5) * 0.5 + 0.5;
    float c3 = sin(dir.z * 5.0 + dir.y * 3.5 - time * 0.6) * 0.5 + 0.5;
    float causticBlend = c1 * c2 * 0.7 + c3 * 0.3;

    // Warm accent from internal caustic light
    env += vec3(0.05, 0.03, 0.07) * causticBlend;

    return env;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Soap-bubble thin-film iridescence (AC 11a)
  //
  // Physical basis: constructive/destructive interference of light reflected
  // from the inner and outer surfaces of a thin soap film. The optical path
  // difference (OPD) depends on:
  //   OPD = 2 · n · d · cos(θ)
  // where n = film refractive index (~1.34 for soap), d = film thickness,
  // θ = viewing angle. Different wavelengths (R/G/B) peak at different OPDs,
  // creating the characteristic rainbow colour that varies continuously with
  // viewing angle across the sphere surface.
  //
  // Implementation: we approximate OPD via NdotV (cos θ at each fragment),
  // then feed that phase into three cosine oscillators at the primaries'
  // 120 ° phase offsets to reconstruct a spectrally-correct colour.
  //
  // soapFilmSpectrum — single thin-film layer at one effective thickness.
  //   cosAngle : NdotV clamped to [0,1]  (1 = face-on, 0 = grazing edge)
  //   hueShift : per-blob seed in radians (0–2π)
  // ──────────────────────────────────────────────────────────────────────────
  vec3 soapFilmSpectrum(float cosAngle, float hueShift) {
    // Phase ∝ optical path difference for this viewing angle.
    // Factor 15.708 ≈ 5π spans ~2.5 full rainbow cycles from centre to edge,
    // matching the tight concentric bands visible on real soap bubbles.
    // (1.0 - cosAngle) maps edge→0 as face-on→0, so bands radiate outward.
    float phase = (1.0 - cosAngle) * 15.708 + hueShift;

    // RGB spectral channels — primaries sit 120 ° (2π/3 rad) apart on the
    // colour wheel, so the three cosines sweep through complementary hues.
    float r = 0.5 + 0.5 * cos(phase);
    float g = 0.5 + 0.5 * cos(phase + 2.09440);   // +120 °
    float b = 0.5 + 0.5 * cos(phase + 4.18879);   // +240 °

    return vec3(r, g, b);
  }

  // iridescentSheen — three stacked thin-film layers at different thicknesses.
  //
  // Each layer has a different spatial frequency and hue offset, mimicking the
  // overlapping interference patterns produced by a real bubble whose thickness
  // varies across its surface.  The weighted blend yields the complex, shifting
  // rainbow seen on actual soap films.
  vec3 iridescentSheen(float NdotV, float hueOffset) {
    // Layer 1 – primary rainbow (d ≈ 1×)
    vec3 layer1 = soapFilmSpectrum(NdotV,         hueOffset);
    // Layer 2 – slightly thicker film (d ≈ 1.65×), offset hue
    vec3 layer2 = soapFilmSpectrum(NdotV * 1.65,  hueOffset + 1.04720);  // +60 °
    // Layer 3 – thinnest, high-frequency fine banding (d ≈ 2.7×)
    vec3 layer3 = soapFilmSpectrum(NdotV * 2.70,  hueOffset + 3.66519);  // +210 °

    // Weighted blend: primary layer dominates, finer layers add complexity
    return layer1 * 0.55 + layer2 * 0.30 + layer3 * 0.15;
  }

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(vViewDirection);

    // --- Fresnel: core glass-like effect ---
    // Edges catch more light, creating transparent glass rim
    float NdotV = abs(dot(V, N));
    float fresnel = pow(1.0 - NdotV, uFresnelPower);
    fresnel *= uFresnelIntensity;

    // Resolution-aware anti-aliasing: soften Fresnel edge on lower-res displays
    // to avoid harsh aliased edges, sharpen on higher-res where detail is visible
    float resFactor = clamp(min(uResolution.x, uResolution.y) / 1080.0, 0.5, 1.5);
    fresnel = mix(fresnel * 0.85, fresnel, smoothstep(0.6, 1.0, resFactor));

    // === Refraction simulation with chromatic aberration ===
    // Each color channel refracts at a slightly different index of refraction
    // (like a prism), creating the characteristic prismatic color-split
    // seen in real glass, crystal, and soap bubbles.
    float iorR = 1.02;    // Red bends least
    float iorG = 1.035;   // Green in the middle
    float iorB = 1.05;    // Blue bends most

    // GLSL refract() computes Snell's law: eta = n1/n2 (air=1.0 into glass)
    vec3 refractR = refract(-V, N, 1.0 / iorR);
    vec3 refractG = refract(-V, N, 1.0 / iorG);
    vec3 refractB = refract(-V, N, 1.0 / iorB);

    // Reflection for Fresnel blend and TIR fallback
    vec3 reflected = reflect(-V, N);

    // Handle total internal reflection: refract() returns vec3(0) on TIR
    if (dot(refractR, refractR) < 0.001) refractR = reflected;
    if (dot(refractG, refractG) < 0.001) refractG = reflected;
    if (dot(refractB, refractB) < 0.001) refractB = reflected;

    // Sample procedural environment along each refracted ray
    float t = uTime;
    vec3 envR = sampleEnvironment(refractR, t);
    vec3 envG = sampleEnvironment(refractG, t);
    vec3 envB = sampleEnvironment(refractB, t);

    // Combine per-channel → chromatic refraction color
    vec3 refractionColor = vec3(envR.r, envG.g, envB.b);

    // Reflection color (what light bounces off the surface)
    vec3 reflectionColor = sampleEnvironment(reflected, t);

    // Schlick Fresnel blend: glass reflects more at grazing angles
    vec3 glassColor = mix(refractionColor, reflectionColor, fresnel * 0.45);

    // --- Base color: ethereal palette gradient across the surface ---
    float colorMix = vDisplacement * 2.0 + 0.5;
    vec3 baseColor = mix(uColorA, uColorB, clamp(colorMix, 0.0, 1.0));

    // --- Iridescent shift near mouse ---
    float mouseInfluence = smoothstep(2.5, 0.0, vMouseDist) * uMouseInfluence;
    vec3 iridescent = mix(baseColor, uColorC, mouseInfluence * 0.35);

    // --- Subtle time-based color shimmer ---
    // Two offset waves create a dreamy, slowly-shifting color field
    float shimmer = sin(vWorldPosition.x * 2.5 + vWorldPosition.y * 1.8 + uTime * 0.35) * 0.5 + 0.5;
    float shimmer2 = sin(vWorldPosition.y * 3.0 - vWorldPosition.x * 1.5 + uTime * 0.25) * 0.5 + 0.5;
    vec3 tintedColor = mix(iridescent, uColorC, shimmer * 0.08 + shimmer2 * 0.05);

    // === Combine refraction glass with ethereal tint ===
    // The blob is a translucent glassy form:
    // - Refraction provides the glass depth illusion (light bending through)
    // - Base tint provides the ethereal color identity
    // - Fresnel controls the blend: more refraction at edges, more tint at center
    float glassBlend = 0.3 + fresnel * 0.2;
    vec3 combinedColor = mix(tintedColor, glassColor, glassBlend);

    // --- Internal scattering glow ---
    // Light scattering inside the volume: thicker center areas glow softly
    float scatterDepth = pow(NdotV, 0.8);
    vec3 scatterTint = mix(uColorB, uColorC, shimmer) * 0.10;
    combinedColor += scatterTint * scatterDepth;

    // --- Glass highlight: bright Fresnel rim ---
    combinedColor += vec3(1.0, 1.0, 1.0) * fresnel * 0.18;

    // --- Internal caustics (light focusing patterns) ---
    float caustic = sin(vWorldPosition.x * 8.0 + uTime * 0.6)
                  * sin(vWorldPosition.y * 6.0 - uTime * 0.4)
                  * sin(vWorldPosition.z * 7.0 + uTime * 0.5);
    caustic = caustic * 0.5 + 0.5;
    combinedColor += vec3(0.96, 0.97, 1.0) * caustic * 0.03 * NdotV;

    // ── Soap-bubble iridescent sheen overlay (AC 11a + 11b + 11c) ───────────
    // AC 11b: velocity-driven hue animation.
    // At rest (uVelocitySpeed ≈ 0) the hue rotates very slowly (0.15 rad/s).
    // At full speed (uVelocitySpeed = 1) it sweeps at 3.5 rad/s — a fast,
    // vivid rainbow roll.  The linear mix means even gentle motion produces
    // a noticeable shift, while fast movement gives dramatic colour cycling.
    float hueRate  = mix(0.15, 3.5, uVelocitySpeed);
    float dynHue   = uIridescentHue + uTime * hueRate;

    // AC 11c: parallax sheen rotation — rotate the effective light direction
    // used for the thin-film NdotV so the highlight band sweeps around the
    // blob surface as it moves across the screen or the device tilts.
    //
    // Physical intuition: a real soap bubble's rainbow shifts as you move your
    // head — a different part of the sphere faces you, so the optical-path-
    // difference (and therefore colour) changes.  Here we simulate that by
    // computing a "virtual light source" direction from uSheenAngle and mixing
    // its NdotL with the viewer NdotV before feeding into iridescentSheen().
    //
    // uSheenAngle (radians) is updated every frame in PhysicsBlob from:
    //   • blob NDC position  → gives parallax as the blob drifts
    //   • gravity/gyro direction → gives tilt response on mobile & mouse
    //
    // Light sits slightly in front of the blob (z=0.8) so grazing angles
    // still illuminate and the directional pull reads naturally.
    vec3 sheenLightDir = normalize(vec3(
      cos(uSheenAngle) * 0.55,
      sin(uSheenAngle) * 0.55,
      0.8
    ));
    float NdotL = abs(dot(N, sheenLightDir));

    // Blend NdotV (eye angle) with NdotL (virtual light angle).
    // Weight 0.45 toward NdotL: enough to produce a visible highlight
    // rotation without overriding the Fresnel edge silhouette.
    float sheenNdotV = mix(NdotV, NdotL, 0.45);

    // Compute thin-film spectral colour using the blended angle.
    vec3 sheenColor = iridescentSheen(sheenNdotV, dynHue);

    // Blend weight: strongest at grazing edges (pow falloff from 1-NdotV),
    // further boosted by the Fresnel rim so iridescence concentrates where
    // the soap-bubble effect is most visible on a real bubble.
    // Clamped to 0.62 so the underlying glass/tint colour is never completely
    // replaced — the sheen sits "on top" as a translucent spectral film.
    float sheenWeight = clamp(
      pow(1.0 - NdotV, 1.4) * 0.65 + fresnel * 0.30,
      0.0, 0.62
    );

    // Mix: blend existing glass/tint colour toward the spectral sheen.
    // At fully face-on pixels (sheenWeight ≈ 0) the tint dominates;
    // at edges (sheenWeight ≈ 0.62) roughly 2/3 of the colour is spectral.
    combinedColor = mix(combinedColor, sheenColor, sheenWeight);

    // --- Final alpha ---
    // More opaque at edges (Fresnel), subtle body, slightly more near mouse
    float centerTransparency = NdotV * 0.10;
    float edgeOpacity = fresnel * 0.30;
    float mouseGlow = mouseInfluence * 0.05;
    float scatterOpacity = scatterDepth * 0.04;
    float alpha = uOpacity + edgeOpacity - centerTransparency + mouseGlow + scatterOpacity;
    alpha = clamp(alpha, 0.06, 0.75);

    gl_FragColor = vec4(combinedColor, alpha);
  }
`;

/**
 * Default uniform values for the deformation shader.
 * Tuned for ethereal glass-like appearance on light backgrounds.
 * These can be overridden by the component for customization.
 */
export const defaultDeformationUniforms = {
  uTime: { value: 0 },
  uMouseWorld: { value: new Float32Array([100, 100, 100]) },
  uMouseVelocity: { value: 0 },
  uMouseInfluence: { value: 1.0 },
  uDeformStrength: { value: 0.35 },
  uRippleSpeed: { value: 4.0 },
  uRippleDecay: { value: 1.8 },
  uResolution: { value: new Float32Array([1920, 1080]) },       // Physical pixel resolution (updated on resize)
  uColorA: { value: new Float32Array([0.82, 0.86, 0.94]) },    // Pale blue-white (glass tint)
  uColorB: { value: new Float32Array([0.75, 0.80, 0.90]) },    // Soft blue (slightly deeper for definition)
  uColorC: { value: new Float32Array([0.88, 0.82, 0.93]) },    // Lavender accent
  uOpacity: { value: 0.30 },                                    // Lower base opacity for ethereal transparency
  uFresnelPower: { value: 2.8 },                                // Sharper edge definition against light bg
  uFresnelIntensity: { value: 1.4 },                            // Stronger edge glow for glass look
  // Soap-bubble iridescent sheen (AC 11a) — per-blob hue seed in radians [0, 2π]
  uIridescentHue: { value: 0 },
  // Velocity-driven hue speed (AC 11b) — normalised blob speed [0, 1]
  uVelocitySpeed: { value: 0 },
  // Parallax sheen rotation (AC 11c) — angle in radians from blob screen position
  // + gravity/gyroscope direction; updated every frame in PhysicsBlob
  uSheenAngle: { value: 0 },
};
