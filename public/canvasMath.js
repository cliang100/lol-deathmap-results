export function gameToCanvas(x, y, canvasSize = 512) {
    const minX = -120, maxX = 14870;
    const minY = -120, maxY = 14980;

    const canvasX = ((x - minX) / (maxX - minX)) * canvasSize;
    const canvasY = canvasSize - ((y - minY) / (maxY - minY)) * canvasSize;

    return { canvasX, canvasY };
}

export function intensityToColor(alpha) {
    const stops = [
        // One warm hue, dark to white-hot: rainbow greens and yellows vanished into the map's paths.
        [0, [90, 10, 30]],
        [110, [220, 40, 40]],
        [190, [255, 160, 40]],
        [255, [255, 240, 190]],
    ];

    for (let i = 0; i < stops.length - 1; i ++) {
        const [t1, c1] = stops[i];
        const [t2, c2] = stops[i + 1];

        if (alpha >= t1 && alpha <= t2) {
            const ratio = (alpha - t1) / (t2 - t1);
            return [
                Math.round(c1[0] + (c2[0] - c1[0]) * ratio),
                Math.round(c1[1] + (c2[1] - c1[1]) * ratio),
                Math.round(c1[2] + (c2[2] - c1[2]) * ratio),
            ];
        }
    }
    return stops[stops.length - 1][1];
}


// Greedy: the point with the most neighbours takes them all, then repeat on what's left.
// Gives the 3D view one clean column per hotspot instead of a bundle of overlapping ones.
export function clusterDeaths(points, radius) {
    const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= radius;
    let left = points;
    const clusters = [];
    while (left.length) {
        const center = left.reduce((best, p) =>
            left.filter(q => near(p, q)).length > left.filter(q => near(best, q)).length ? p : best);
        const members = left.filter(q => near(center, q));
        clusters.push({
            x: members.reduce((s, q) => s + q[0], 0) / members.length,
            z: members.reduce((s, q) => s + q[1], 0) / members.length,
            count: members.length,
        });
        left = left.filter(q => !near(center, q));
    }
    return clusters;
}
