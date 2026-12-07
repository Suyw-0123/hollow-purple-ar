import { describe, expect, it } from 'vitest';
import { FeatureExtractor, Finger, jointAngle, type Vec3 } from './features';

const cfg = { extendedDeg: 160, curledDeg: 120 };

/**
 * A flat hand whose fingers bend at the second joint by `bend` degrees
 * (0 = straight). Image and world landmarks share the same shape here.
 */
function handWithBend(bend: number[], offsetX = 0): Vec3[] {
  const points: Vec3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  points[0] = { x: offsetX, y: 0, z: 0 };
  for (let finger = 0; finger < 5; finger++) {
    const base = 1 + finger * 4;
    const x = offsetX + (finger - 2) * 20;
    const rad = (bend[finger] * Math.PI) / 180;
    points[base] = { x, y: -60, z: 0 };
    points[base + 1] = { x, y: -100, z: 0 };
    // Bend toward the camera (-z) around the second joint.
    points[base + 2] = { x, y: -100 - 25 * Math.cos(rad), z: -25 * Math.sin(rad) };
    points[base + 3] = { x, y: -100 - 50 * Math.cos(rad), z: -50 * Math.sin(rad) };
  }
  return points;
}

describe('jointAngle', () => {
  it('is 180° for a straight line and 90° for a right angle', () => {
    const a = { x: 0, y: 0, z: 0 };
    const b = { x: 1, y: 0, z: 0 };
    expect(jointAngle(a, b, { x: 2, y: 0, z: 0 })).toBeCloseTo(180);
    expect(jointAngle(a, b, { x: 1, y: 1, z: 0 })).toBeCloseTo(90);
  });
});

describe('FeatureExtractor', () => {
  it('classifies straight and bent fingers', () => {
    const fx = new FeatureExtractor(cfg);
    const points = handWithBend([0, 0, 90, 90, 90]);
    const f = fx.update(0, points, points);
    expect(f.angles[Finger.INDEX]).toBeCloseTo(180);
    expect(f.angles[Finger.MIDDLE]).toBeCloseTo(90);
    expect(f.extended).toEqual([true, true, false, false, false]);
  });

  it('keeps the previous judgment between the two thresholds', () => {
    const fx = new FeatureExtractor(cfg);
    const straight = handWithBend([0, 0, 0, 0, 0]);
    expect(fx.update(0, straight, straight).extended[Finger.INDEX]).toBe(true);
    // 40° of bend gives a 140° joint angle: inside the dead band.
    const halfway = handWithBend([0, 40, 0, 0, 0]);
    expect(fx.update(33, halfway, halfway).extended[Finger.INDEX]).toBe(true);
    const bent = handWithBend([0, 80, 0, 0, 0]);
    expect(fx.update(66, bent, bent).extended[Finger.INDEX]).toBe(false);
    expect(fx.update(99, halfway, halfway).extended[Finger.INDEX]).toBe(false);
  });

  it('measures index tip speed in palms per second', () => {
    const fx = new FeatureExtractor(cfg);
    const a = handWithBend([0, 0, 0, 0, 0]);
    const b = handWithBend([0, 0, 0, 0, 0], 30);
    fx.update(0, a, a);
    const f = fx.update(100, b, b);
    // Palm (wrist to middle root) is 60 px; the tip moved 30 px in 0.1 s = 300 px/s = 5 palms/s.
    expect(f.palm).toBeCloseTo(60);
    expect(f.tipSpeed).toBeCloseTo(5);
    expect(f.tipVelocity.x).toBeCloseTo(300);
  });

  it('does not measure speed across a long gap', () => {
    const fx = new FeatureExtractor(cfg);
    const a = handWithBend([0, 0, 0, 0, 0]);
    const b = handWithBend([0, 0, 0, 0, 0], 30);
    fx.update(0, a, a);
    expect(fx.update(1000, b, b).tipSpeed).toBe(0);
  });
});
