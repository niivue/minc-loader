import { describe, it, expect } from 'vitest'
import { promises as fs } from 'fs'
import { join } from 'path'
import { mnc2nii } from '../src/lib/loader.js'
import * as nifti from 'nifti-reader-js'

const convert = async (file) => mnc2nii(await fs.readFile(join(__dirname, 'testData', file)))

const testCases = [
  { file: 'ax2.mnc', note: 'two axial HDF5 MINC2', dims: [64, 64, 35, 2], datatypeCode: 16 },
  { file: 'corM1.mnc', note: 'one coronal netcdf MINC1', dims: [64, 64, 35, 0], datatypeCode: 16 },
  { file: 'sag.mnc', note: 'one sagittal HDF5 MINC2', dims: [64, 64, 35, 0], datatypeCode: 16 },
  // uint8 with valid_range 0..255 mapped to image-min/max 0..92.55
  {
    file: 'RAS.mnc',
    note: 'one axial HDF5 MINC2',
    dims: [64, 79, 67, 0],
    datatypeCode: 2,
    slope: 92.5538831949234 / 255
  },
  // rawtominc dynamic PET: time has irregular spacing (frame times 0, 10, 30)
  { file: 'petM1.mnc', note: '4D netcdf MINC1 with irregular time', dims: [2, 2, 2, 3], datatypeCode: 16 },
  // rawtominc 2D + time re-encoded with time unlimited: no zspace, time has no variable and is the sole
  // record variable with an unpadded 18-byte record
  { file: 'time2dM1.mnc', note: '2D time series netcdf MINC1', dims: [3, 3, 1, 2], datatypeCode: 4 },
  // 2x2x2x3 gzip chunks, including padded edge chunks
  { file: 'rgb.mnc', note: 'chunked RGB HDF5 MINC2', dims: [4, 3, 2, 0], datatypeCode: 128, rgb: true },
  {
    file: 'rgbM1.mnc',
    note: 'RGB netcdf MINC1, vector_dimension has no variable, no valid_range',
    dims: [4, 3, 2, 0],
    datatypeCode: 128,
    rgb: true
  }
]

describe('MINC Conversion Tests', () => {
  testCases.forEach(({ file, note, dims, datatypeCode, slope, rgb }) => {
    it(`converts ${file} (${note})`, async () => {
      const niidata = await convert(file)
      const hdr = nifti.readHeader(niidata.buffer)
      expect(hdr.dims.slice(1, 5)).toEqual(dims)
      expect(hdr.datatypeCode).toEqual(datatypeCode)
      if (slope) {
        expect(hdr.scl_slope).toBeCloseTo(slope, 6)
      }
      if (rgb) {
        // fixtures store 0..71 in order: catches planar or misplaced chunks
        expect(Array.from(niidata.subarray(352))).toEqual([...Array(72).keys()])
      }
    })
  })
  // real value = stored * scl_slope + scl_inter, compared with nibabel
  const realCases = [
    // float64 with per-slice image-min/max: no scaling and no float32 rounding
    { file: 'floatM1.mnc', real: [0, 10 + 2 ** -30, 20], digits: 12 },
    // signtype unsigned with a short-typed, reversed valid_range of 60000..0; 65535 clamps to the top
    { file: 'ushortM1.mnc', real: [0, 1, 0.5] },
    // only valid_max: the minimum defaults to the type limit (libminc miget_valid_range)
    { file: 'maxonlyM1.mnc', real: [0, 1, 2048 / 4095] },
    // image-min == image-max must not yield scl_slope 0
    { file: 'constM1.mnc', real: [7, 7, 7] },
    // written by rawtominc + mincconvert -2 -compress: v2 filter pipeline with deflate and fletcher32
    { file: 'libminc2z.mnc', real: [0, 0.81261921, 0.62523842] },
    // libminc2z.mnc repacked with fletcher32 applied before deflate: filters undone in reverse order
    { file: 'fletfirst.mnc', real: [0, 0.81261921, 0.62523842] },
    // h5py MINC2 with an int16 valid_range: v1 object headers pad the attribute to 8 bytes
    { file: 'padattr.mnc', real: [0.676, 1.138, 4.06] },
    // libminc2z.mnc copied by h5py (earliest format): v0 superblock with v2 object headers, 8-byte offsets, 4-byte lengths
    { file: 'len4.mnc', real: [0, 0.81261921, 0.62523842] },
    // libminc2z.mnc with its chunk stored uncompressed and filter_mask bit 0 set (deflate skipped)
    { file: 'maskedchunk.mnc', real: [0, 0.81261921, 0.62523842] },
    // scalar image-min with image-max varying along x (an inner dim): pre-scaled float32 (mincextract -normalize)
    { file: 'asymM1.mnc', real: [0, 2, 0, 2] },
    // per-slice image-max [2, 3] without image-min: libminc ignores it and uses 0/1 for both
    { file: 'nominM1.mnc', real: [0, 1, 0, 1] },
    // no image-min/image-max: libminc defaults them to 0/1 (mincextract -normalize)
    { file: 'time2dM1.mnc', real: [0.50000763, 0.50002289, 0.50003815] }
  ]
  realCases.forEach(({ file, real, digits = 6 }) => {
    it(`maps ${file} to real values`, async () => {
      const niidata = await convert(file)
      const hdr = nifti.readHeader(niidata.buffer)
      const ctor = { 4: Int16Array, 512: Uint16Array, 16: Float32Array, 64: Float64Array }[hdr.datatypeCode]
      const raw = new ctor(niidata.slice(352).buffer).subarray(0, real.length)
      // NIfTI readers ignore scl_slope 0 and use the stored value
      const toReal = hdr.scl_slope === 0 ? (v) => v : (v) => v * hdr.scl_slope + hdr.scl_inter
      Array.from(raw).forEach((v, i) => expect(toReal(v)).toBeCloseTo(real[i], digits))
    })
  })
  it('rejects a truncated MINC1 rather than dropping its image-min/max', async () => {
    // constM1 stores image-min/max after image, so a short file would otherwise fall back to 0..1
    const bytes = await fs.readFile(join(__dirname, 'testData', 'constM1.mnc'))
    await expect(mnc2nii(bytes.subarray(0, bytes.length - 8))).rejects.toThrow('truncated')
  })
  it('rejects a chunk whose Fletcher32 checksum does not match', async () => {
    const bytes = await fs.readFile(join(__dirname, 'testData', 'libminc2z.mnc'))
    bytes[9289 + 10] ^= 0xff // inside the single 63-byte image chunk
    await expect(mnc2nii(bytes)).rejects.toThrow('Fletcher32')
  })
  it('gives a rotated 2D image an invertible affine', async () => {
    // rawtominc 2D in the x-z plane: the absent yspace must not reuse the z direction
    const { affine: a } = nifti.readHeader((await convert('rot2dM1.mnc')).buffer)
    const det =
      a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) -
      a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
      a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
    expect(Math.abs(det)).toBeCloseTo(1, 6)
  })
  it('reads dense attributes past a v2 B-tree internal node', async () => {
    // libminc2z + minc_modify_header adding 30 xspace attributes: those in B-tree child nodes (incl. step) were lost
    const { affine } = nifti.readHeader((await convert('manyattr.mnc')).buffer)
    expect(affine.slice(0, 3).map((row) => row.slice(0, 3))).toEqual([
      [2, 0, 0],
      [0, 3, 0],
      [0, 0, 4]
    ])
  })
})
