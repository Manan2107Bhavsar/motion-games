// Camera -> screen mapping pipeline:
//   camera normalized (0..1, as MediaPipe gives it)
//     -> "view" normalized: mirrored (TV mode) or through the projector homography
//     -> reach box remap (per player): the comfortable-reach rectangle becomes the full screen
//     -> screen CSS pixels
// Values outside the reach box map outside the screen; consumers clamp when needed.

import { applyHomography } from './homography.js';

export class Mapper {
  constructor() {
    this.mirror = true;
    this.H = null;           // projector homography camera->view, or null
    this.width = 1;          // screen size in CSS px
    this.height = 1;
  }

  camToView(x, y) {
    if (this.H) return applyHomography(this.H, x, y);
    return { x: this.mirror ? 1 - x : x, y };
  }

  viewToScreen(v, reach = null) {
    let { x, y } = v;
    if (reach) {
      x = (x - reach.x0) / (reach.x1 - reach.x0);
      y = (y - reach.y0) / (reach.y1 - reach.y0);
    }
    return { x: x * this.width, y: y * this.height };
  }

  camToScreen(x, y, reach = null) { return this.viewToScreen(this.camToView(x, y), reach); }
}
