// ── the holographic kit: one fibre-optic language for both portal rooms ────
// Neither room draws an object any more. The projector and the tome are light
// held in shape: additive fibre filaments over a deep-void stage, Fresnel
// shells that glow only at their rims, and soft bokeh drifting in the air.
// Those three ideas live here, so the two engines cannot drift apart.
//
// There is no `import three` on purpose: each engine hands in the Three build
// it loaded itself. Everything created through the kit is tracked, so destroy()
// can hand the GPU back when the route is left.

export const HOLO = {
  void: "#03050A",
  cobalt: "#0B63F6",
  cyan: "#38BDF8",
  indigo: "#1E3A8A",
  ice: "#E0F2FE",
};

const TAU = Math.PI * 2;

const FRESNEL_VERTEX = `
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

// A shell, never a surface: the faces stay near-invisible, the silhouette
// burns. That rim is what makes a filament assembly read as a solid object.
const FRESNEL_FRAGMENT = `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uPower;
  uniform float uCore;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float f = 1.0 - abs(dot(normalize(vNormal), normalize(vView)));
    float rim = pow(clamp(f, 0.0, 1.0), uPower);
    float a = (uCore + rim) * uOpacity;
    if (a <= 0.002) discard;
    gl_FragColor = vec4(uColor * (uCore * 0.9 + rim * 1.35), a);
  }
`;

// Fibres glow brightest where they turn away from the eye, the way a real
// light pipe does: a hot core plus a soft falloff at the tube's edge.
const FIBRE_FRAGMENT = `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uCore;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float f = 1.0 - abs(dot(normalize(vNormal), normalize(vView)));
    float rim = pow(clamp(f, 0.0, 1.0), 1.35);
    gl_FragColor = vec4(uColor * (uCore + rim * 1.2), uOpacity * (0.5 + 0.5 * rim));
  }
`;

export function createHolo(THREE) {
  const tracked = new Set();
  const track = (item) => {
    if (item) tracked.add(item);
    return item;
  };
  const vec = (p) => (p.isVector3 ? p : new THREE.Vector3(p[0], p[1], p[2]));

  function fresnel(hex, { opacity = 0.5, power = 2.0, core = 0.06 } = {}) {
    return track(
      new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(hex) },
          uOpacity: { value: opacity },
          uPower: { value: power },
          uCore: { value: core },
        },
        vertexShader: FRESNEL_VERTEX,
        fragmentShader: FRESNEL_FRAGMENT,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
  }

  function fibre(hex, { opacity = 0.9, core = 0.5 } = {}) {
    return track(
      new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(hex) },
          uOpacity: { value: opacity },
          uCore: { value: core },
        },
        vertexShader: FRESNEL_VERTEX,
        fragmentShader: FIBRE_FRAGMENT,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
  }

  // A curved light pipe through the given points.
  function tube(points, options = {}) {
    const {
      radius = 0.012,
      color = HOLO.cyan,
      opacity = 0.9,
      core = 0.5,
      closed = false,
      segments = 42,
      radial = 5,
      curveType = THREE.CatmullRomCurve3,
    } = options;
    const curve = new curveType(points.map(vec), closed);
    const geometry = track(new THREE.TubeGeometry(curve, segments, radius, radial, closed));
    return new THREE.Mesh(geometry, fibre(color, { opacity, core }));
  }

  // A glowing ring, optionally an arc (an energy sweep rather than a disc).
  function ring(radius, options = {}) {
    const {
      thickness = 0.01,
      color = HOLO.cyan,
      opacity = 0.9,
      core = 0.5,
      arc = TAU,
      segments = 72,
      radial = 5,
    } = options;
    const geometry = track(new THREE.TorusGeometry(radius, thickness, radial, segments, arc));
    return new THREE.Mesh(geometry, fibre(color, { opacity, core }));
  }

  let dot = null;
  // One soft radial dot, shared by every sprite and point cloud.
  function softSprite() {
    if (dot) return dot;
    const size = 32;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.35, "rgba(255,255,255,0.55)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    dot = track(new THREE.CanvasTexture(canvas));
    dot.needsUpdate = true;
    return dot;
  }

  // Bokeh: points scattered through a box of air. The engine animates the
  // positions itself; the kit owns the texture and the material.
  function bokeh({ count = 120, color = HOLO.cyan, size = 0.05, opacity = 0, spread = [3, 2, 2], seed = Math.random } = {}) {
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = (seed() - 0.5) * spread[0];
      positions[i * 3 + 1] = (seed() - 0.5) * spread[1];
      positions[i * 3 + 2] = (seed() - 0.5) * spread[2];
    }
    const geometry = track(new THREE.BufferGeometry());
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const material = track(
      new THREE.PointsMaterial({
        map: softSprite(),
        size,
        sizeAttenuation: true,
        color: new THREE.Color(color),
        transparent: true,
        opacity,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    return points;
  }

  function glow(hex, opacity = 0, size = 0.8) {
    const sprite = new THREE.Sprite(
      track(
        new THREE.SpriteMaterial({
          map: softSprite(),
          color: new THREE.Color(hex),
          transparent: true,
          opacity,
          depthWrite: false,
          depthTest: false,
          blending: THREE.AdditiveBlending,
        }),
      ),
    );
    sprite.scale.setScalar(size);
    return sprite;
  }

  // Hand every geometry, material and generated texture back to the driver.
  function dispose() {
    for (const item of tracked) {
      if (item.isTexture) item.dispose();
      else item.dispose?.();
    }
    tracked.clear();
    dot = null;
  }

  return { palette: HOLO, track, vec, fresnel, fibre, tube, ring, bokeh, glow, softSprite, dispose };
}
