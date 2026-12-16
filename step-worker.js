/* Parses STEP / IGES files off the main thread with OpenCascade (occt-import-js). */
importScripts('vendor/occt/occt-import-js.js');

const occtReady = occtimportjs({ locateFile: (p) => 'vendor/occt/' + p });

const PARAMS = {
  linearUnit: 'millimeter',
  linearDeflectionType: 'bounding_box_ratio',
  linearDeflection: 0.001,
  angularDeflection: 0.35,
};

self.onmessage = async (e) => {
  const { id, buffer, ext } = e.data;
  try {
    const occt = await occtReady;
    const bytes = new Uint8Array(buffer);
    const result = (ext === 'igs' || ext === 'iges')
      ? occt.ReadIgesFile(bytes, PARAMS)
      : occt.ReadStepFile(bytes, PARAMS);
    if (!result || !result.success) throw new Error('The file could not be read as a STEP/IGES model.');

    const transfer = [];
    const meshes = result.meshes.map((m) => {
      const position = new Float32Array(m.attributes.position.array);
      const normal = m.attributes.normal ? new Float32Array(m.attributes.normal.array) : null;
      const index = new Uint32Array(m.index.array);
      transfer.push(position.buffer, index.buffer);
      if (normal) transfer.push(normal.buffer);
      return {
        name: m.name || '',
        color: m.color || null,
        faces: (m.brep_faces || []).map((f) => [f.first, f.last, f.color || null]),
        position, normal, index,
      };
    });
    self.postMessage({ id, ok: true, meshes }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
