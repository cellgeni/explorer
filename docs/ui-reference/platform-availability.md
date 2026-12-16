# Platform Availability

Part of the [UI reference](../ui-reference.md).

From the capabilities in `src/features/app-shell/platformAdapter.ts`:

| Feature                                        | Xenium                         | Atera                                       | Visium        | Visium HD         | MERSCOPE         | CosMx            | H5AD             | SpatialData      | Image            |
| ---------------------------------------------- | ------------------------------ | ------------------------------------------- | ------------- | ----------------- | ---------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| Cells section                                  | ✓                              | ✓                                           | Spots         | Bins              | ✓                | ✓                | ✓                | ✓                | —                |
| Transcripts section                            | ✓                              | Selected genes                              | —             | —                 | With transcripts | —                | —                | With points      | —                |
| All-feature transcripts                        | Native density + exact         | Cell summary                                | —             | —                 | Density + exact  | —                | —                | Density + exact  | —                |
| ROI transcript export                          | ✓                              | Selected genes                              | —             | —                 | ✓                | —                | —                | ✓                | —                |
| Magic Lens                                     | ✓                              | ✓                                           | Spots         | ✓                 | ✓                | ✓                | ✓                | ✓                | —                |
| Cell card                                      | Cell Info + Z histogram        | Observations + Z histogram (selected genes) | Observations  | Bin Info          | Observations     | Observations     | Observations     | Observations     | —                |
| Cell-id annotations                            | ✓                              | ✓                                           | ✓             | —                 | ✓                | ✓                | ✓                | ✓                | —                |
| GeoJSON shapes                                 | ✓                              | ✓                                           | ✓             | ✓                 | ✓                | ✓                | ✓                | ✓                | ✓                |
| Cell boundaries                                | ✓                              | ✓                                           | Spot outlines | Segmented outputs | ✓ (read whole)   | ✓ (read whole)   | Attached labels  | ✓ (shapes)       | Imported         |
| Nucleus boundaries                             | ✓                              | ✓                                           | —             | ✓                 | —                | —                | —                | ✓ (shapes)       | —                |
| Segment Region (Cellpose-SAM)                  | ✓ (WebGPU), matched with cells | ✓ (WebGPU), matched with cells              | —             | —                 | —                | —                | —                | —                | ✓ (WebGPU)       |
| Segment Region (StarDist)                      | ✓, matched with nuclei         | ✓, matched with nuclei                      | —             | —                 | —                | —                | —                | —                | ✓                |
| Selection card                                 | Cells                          | Cells                                       | Cells (spots) | Bins              | Cells            | Cells            | Cells            | Cells            | New shape        |
| Plots panel                                    | ✓                              | ✓                                           | ✓             | —                 | ✓                | ✓                | ✓                | ✓ (with a table) | —                |
| Cell Query panel                               | ✓                              | ✓                                           | Spots         | —                 | ✓                | ✓                | ✓                | ✓                | —                |
| Python panel                                   | ✓                              | ✓                                           | Spots         | —                 | ✓                | ✓                | ✓                | ✓                | —                |
| Python `cells.gene(…, layer=)`                 | —                              | —                                           | ✓ (an .h5ad)  | —                 | —                | —                | ✓                | ✓ (with a table) | —                |
| Bin size control                               | —                              | —                                           | —             | ✓                 | —                | —                | —                | —                | —                |
| SpatialData view options                       | —                              | —                                           | —             | —                 | —                | —                | —                | ✓                | —                |
| Visium image, library, and off-tissue controls | —                              | —                                           | ✓             | —                 | —                | —                | —                | —                | —                |
| Boundary limit                                 | ✓                              | ✓                                           | ✓             | Disabled          | ✓                | ✓                | ✓                | ✓                | ✓                |
| Morphology checkbox label                      | Morphology image               | Morphology image                            | Tissue image  | Tissue image      | Morphology image | Morphology image | Morphology image | Morphology image | Morphology image |

MERSCOPE has transcripts for a run with `detected_transcripts.csv`, and
SpatialData for a store whose view has a points element. Both are read whole
the first time the Transcripts section asks for them (see
[Transcripts](./layer-panel.md#transcripts)).
