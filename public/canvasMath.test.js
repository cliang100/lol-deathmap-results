import { gameToCanvas, intensityToColor, clusterDeaths } from './canvasMath.js';
import { describe, it, expect } from 'vitest';

describe('gameToCanvas', () => {
  it('maps min bounds to canvas origin', () => {
    const { canvasX, canvasY } = gameToCanvas(-120, -120);
    expect(canvasX).toBeCloseTo(0);
    expect(canvasY).toBeCloseTo(512);
  });

  it('maps max bounds to opposite corner', () => {
    const { canvasX, canvasY } = gameToCanvas(14870, 14980);
    expect(canvasX).toBeCloseTo(512);
    expect(canvasY).toBeCloseTo(0);
  });
  it('maps the map center to the canvas center', () => {
      const { canvasX, canvasY } = gameToCanvas(7375, 7430);
      expect(canvasX).toBeCloseTo(256, 0);
      expect(canvasY).toBeCloseTo(256, 0);
  });

  it('flips Y so high game Y is near the canvas top', () => {
      expect(gameToCanvas(0, 14980).canvasY).toBeCloseTo(0, 0);
  });
});

describe('intensityToColor', () => {
  it('returns dark crimson at 0', () => {
    expect(intensityToColor(0)).toEqual([90, 10, 30]);
  });

  it('returns white-hot at 255', () => {
    expect(intensityToColor(255)).toEqual([255, 240, 190]);
  });

  it('returns red at 110', () => {
    expect(intensityToColor(110)).toEqual([220, 40, 40]);
  });

  it('blends between stops', () => {
    expect(intensityToColor(150)).toEqual([238, 100, 40]);
  });
});
describe('clusterDeaths', () => {
  it('merges nearby deaths into one column and keeps loners apart', () => {
    const clusters = clusterDeaths([[0, 0], [0.01, 0], [0, 0.01], [0.4, 0.4]], 0.05);
    expect(clusters).toHaveLength(2);
    expect(clusters[0].count).toBe(3);
    expect(clusters[1]).toEqual({ x: 0.4, z: 0.4, count: 1 });
  });

  it('counts every death exactly once', () => {
    const points = Array.from({ length: 30 }, (_, i) => [Math.sin(i) * 0.3, Math.cos(i * 1.7) * 0.3]);
    const total = clusterDeaths(points, 0.08).reduce((s, c) => s + c.count, 0);
    expect(total).toBe(30);
  });
});
