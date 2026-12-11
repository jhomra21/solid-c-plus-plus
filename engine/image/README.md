# scx-image

PNG output for screenshots and E2E artifacts. Uses stb_image_write (pinned in `deps.lock.json`).

- `scx::image::write_png(path, size, rgba)`: writes tightly packed RGBA8 rows, creates missing parent directories, returns `std::expected<void, std::string>`.
