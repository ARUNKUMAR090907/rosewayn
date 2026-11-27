# Media guide
- Upload in Admin → Media. Images: JPEG/PNG/WebP, ≤ 8 MB, re-encoded and resized; add alt text. Video: MP4/WebM, ≤ 25 MB (limits in `.env`).
- Hero video: 1080p or smaller, 6–15 s loop, no audio needed (it plays muted), H.264 MP4 under ~8 MB. Always set a **poster image** (used when autoplay is blocked or reduced-motion is on). Dimensions are reserved so there is no layout shift. Visible pause/play is always shown.
- Product images: square or 4:5, ≥ 1200 px, consistent lighting; show each shade swatch truthfully (colour-calibrated photography).
- Only upload media you own or are licensed to use; record the source in `docs/ASSET_SOURCES.md`.
- Local storage (`storage/media`) is for one server; back it up with the database. S3 adapter exists but is untested.
