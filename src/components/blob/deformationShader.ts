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
};
