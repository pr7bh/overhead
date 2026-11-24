// Aircraft silhouettes in a 24 by 24 box, nose up.
export const PATHS = {
  plane: 'M12 1.5c1 0 1.5 1.7 1.5 3.5v4l8.5 5.2v2.2l-8.5-2.8v5l2.9 2.2v1.6L12 21l-4.4 1.4v-1.6l2.9-2.2v-5L2 16.4v-2.2L10.5 9V5c0-1.8.5-3.5 1.5-3.5z',
  light: 'M12 3c.9 0 1.4 1 1.4 2.3v2.9H22v2.9h-8.7l-.6 6.3h3.1v2.2l-3.8.8-3.8-.8v-2.2h3.1l-.6-6.3H2V8.2h8.6V5.3C10.6 4 11.1 3 12 3z',
  helicopter: 'M4.6 3.2 3.2 4.6l5.4 5.4a4 4 0 0 0 2 5.2V20H8.5v1.8h7V20h-2.1v-4.8a4 4 0 0 0 2-5.2l5.4-5.4-1.4-1.4-5.4 5.4a4 4 0 0 0-4 0z',
  vehicle: 'M8 5h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  dot: 'M12 5.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13z',
};
/** Without a heading an arrow shape would claim a direction, so use a dot. */
export const shapeFor = (p) => (p.headingDeg === null ? 'dot' : p.kind in PATHS ? p.kind : 'plane');
