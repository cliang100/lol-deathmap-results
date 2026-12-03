// 3D view: the Rift as a tilted board with a glowing column per death hotspot.
// Bundled with Three.js into public/build/rift3d.js by `npm run build:3d`.
// Same scene as the home page hero (lol-deathmap-home/src/riftScene.ts); keep the two in step.
import * as THREE from 'three';
import { clusterDeaths, intensityToColor } from '../public/canvasMath.js';

const RISE_MS = 1400;
const STAGGER_MS = 500;
const MIN_ELEVATION = 0.3;
const MAX_ELEVATION = 1.35;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// points: [x, z] on a unit square centered on 0 (x right, z toward the blue side).
// Renders only while columns rise, the board is dragged or it coasts to a stop.
// Throws if WebGL is unavailable.
export function mountRiftScene(container, riftUrl, points) {
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', "Summoner's Rift in 3D with a column wherever deaths pile up. Drag or use the arrow keys to turn it.");
    container.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 10);
    // Starts turned 45° so the blue base sits nearest the viewer and the river runs across.
    const view = { yaw: 0, elevation: 0.67, spin: 0 };

    const rig = new THREE.Group();
    scene.add(rig);

    const texture = new THREE.TextureLoader().load(riftUrl, () => wake());
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const board = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ map: texture, color: 0x8a8a8a }),
    );
    board.rotation.x = -Math.PI / 2;
    rig.add(board);

    const glow = glowTexture();
    const columnGroup = new THREE.Group();
    rig.add(columnGroup);
    let columns = [];

    function build(pts) {
        for (const obj of columnGroup.children) {
            obj.geometry.dispose();
            obj.material.dispose();
        }
        columnGroup.clear();
        const clusters = clusterDeaths(pts, 0.035);
        const most = Math.max(1, ...clusters.map(c => c.count));
        columns = clusters.map(c => {
            const t = c.count / most;
            const [r, g, b] = intensityToColor(Math.round(t * 255));
            const color = new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);

            const geometry = new THREE.CylinderGeometry(0.005 + 0.006 * t, 0.007 + 0.008 * t, 1, 16);
            geometry.translate(0, 0.5, 0); // grow up from the ground
            const column = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.92 }));
            column.position.set(c.x, 0, c.z);

            const pool = new THREE.Mesh(
                new THREE.PlaneGeometry(1, 1),
                new THREE.MeshBasicMaterial({ map: glow, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
            );
            pool.rotation.x = -Math.PI / 2;
            pool.position.set(c.x, 0.001, c.z);
            pool.scale.setScalar(0.06 + 0.12 * t);

            columnGroup.add(column, pool);
            return { column, height: 0.03 + 0.3 * t, delay: (1 - t) * STAGGER_MS };
        });
        start = 0;
        wake();
    }

    let start = 0;
    let frame = 0;
    let drag = null;

    function tick(now) {
        if (!start) start = now;
        const elapsed = reduceMotion ? Infinity : now - start;
        for (const { column, height, delay } of columns) {
            const p = clamp((elapsed - delay) / RISE_MS, 0, 1);
            column.scale.y = Math.max(0.0001, height * (1 - (1 - p) ** 3));
        }

        if (!drag) {
            view.yaw += view.spin;
            view.spin *= 0.92;
            if (Math.abs(view.spin) < 0.0005) view.spin = 0;
        }
        rig.rotation.y = Math.PI / 4 + view.yaw;
        // Narrow boxes (the square map, phones) need the camera further back to fit the turned board.
        const distance = Math.max(1.85, 2.55 / camera.aspect);
        camera.position.set(0, distance * Math.sin(view.elevation), distance * Math.cos(view.elevation));
        camera.lookAt(0, 0.02, 0.14);
        renderer.render(scene, camera);

        const rising = elapsed < RISE_MS + STAGGER_MS;
        frame = rising || drag || view.spin ? requestAnimationFrame(tick) : 0;
    }

    function wake() {
        if (!frame) frame = requestAnimationFrame(tick);
    }

    // Touch: horizontal swipes turn the board, vertical ones still scroll the page (touch-action: pan-y).
    canvas.addEventListener('pointerdown', e => {
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
        canvas.setPointerCapture(e.pointerId);
        canvas.classList.add('dragging');
        view.spin = 0;
        wake();
    });
    canvas.addEventListener('pointermove', e => {
        if (!drag || e.pointerId !== drag.id) return;
        const turn = (e.clientX - drag.x) * 0.008;
        view.yaw += turn;
        view.spin = reduceMotion ? 0 : turn;
        view.elevation = clamp(view.elevation + (e.clientY - drag.y) * 0.005, MIN_ELEVATION, MAX_ELEVATION);
        drag.x = e.clientX;
        drag.y = e.clientY;
        drag.at = performance.now();
    });
    const endDrag = e => {
        if (!drag || e.pointerId !== drag.id) return;
        if (performance.now() - drag.at > 80) view.spin = 0; // held still before letting go: no coasting
        drag = null;
        canvas.classList.remove('dragging');
        wake();
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    canvas.addEventListener('keydown', e => {
        const step = { ArrowLeft: [-0.26, 0], ArrowRight: [0.26, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[e.key];
        if (!step) return;
        e.preventDefault();
        view.yaw += step[0];
        view.elevation = clamp(view.elevation + step[1], MIN_ELEVATION, MAX_ELEVATION);
        wake();
    });

    const resize = new ResizeObserver(() => {
        const { clientWidth: w, clientHeight: h } = container;
        if (!w || !h) return;
        renderer.setSize(w, h, false); // CSS sizes the canvas; avoids a resize feedback loop
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        wake();
    });
    resize.observe(container);

    build(points);

    return {
        update: build,
        destroy() {
            cancelAnimationFrame(frame);
            resize.disconnect();
            scene.traverse(obj => {
                if (obj.isMesh) {
                    obj.geometry.dispose();
                    obj.material.dispose();
                }
            });
            texture.dispose();
            glow.dispose();
            renderer.dispose();
            canvas.remove();
        },
    };
}

function glowTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const gradient = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.35)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gradient;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
}
