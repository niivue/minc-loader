import * as nifti from 'nifti-reader-js'
import * as hdf5 from './hdf5.js'
import * as cdf from './cdf.js'

const UNSIGNED = new Map([
  [Int8Array, Uint8Array],
  [Int16Array, Uint16Array],
  [Int32Array, Uint32Array]
])
const SIGNED = new Map([...UNSIGNED].map(([s, u]) => [u, s]))

function typeRange(array) {
  const bits = 8 * array.BYTES_PER_ELEMENT
  const isSigned = UNSIGNED.has(array.constructor)
  return isSigned ? [-(2 ** (bits - 1)), 2 ** (bits - 1) - 1] : [0, 2 ** bits - 1]
}

const DEFAULT_COSINES = { xspace: [1, 0, 0], yspace: [0, 1, 0], zspace: [0, 0, 1] }

const NIFTI_TYPES = new Map([
  [Int8Array, 256],
  [Uint8Array, 2],
  [Int16Array, 4],
  [Uint16Array, 512],
  [Int32Array, 8],
  [Uint32Array, 768],
  [Float32Array, 16],
  [Float64Array, 64]
])

// Reinterpret integer data with the given signedness (MINC1 stores sign in an attribute)
function withSign(array, isUnsigned) {
  const ctor = (isUnsigned ? UNSIGNED : SIGNED).get(array.constructor)
  return ctor ? new ctor(array.buffer, array.byteOffset, array.length) : array
}

// libminc miget_valid_range: range attributes take the image's signedness,
// each missing bound defaults to the type limit, and the pair is ordered
function validRange(image) {
  const isUnsigned = SIGNED.has(image.array.constructor)
  const attr = (name) => {
    const a = hdf5.findAttribute(image, name)
    return typeof a === 'object' ? withSign(a, isUnsigned) : undefined
  }
  const [typeLo, typeHi] = typeRange(image.array)
  const range = attr('valid_range')
  const [a, b] = range?.length === 2 ? range : [attr('valid_min')?.[0] ?? typeLo, attr('valid_max')?.[0] ?? typeHi]
  return a <= b ? [a, b] : [b, a]
}

// Stride of a scaling variable (image-min/max) along each image dimension; 0 where it does not vary
function scaleStrides(scale, order) {
  const names = scale.dims.length ? hdf5.findAttribute(scale, 'dimorder').split(',') : []
  if (names.some((n) => !order.includes(n))) {
    throw new Error('image-min/max vary over a dimension the image lacks.')
  }
  return order.map((n) => {
    const k = names.indexOf(n)
    return k < 0 ? 0 : scale.dims.slice(k + 1).reduce((a, b) => a * b, 1)
  })
}

// Map stored values from [lo, hi] to [image-min, image-max] where those vary per slice or volume
function scaleToFloat(array, dims, order, image_min, image_max, lo, hi) {
  const minStride = scaleStrides(image_min, order)
  const maxStride = scaleStrides(image_max, order)
  // trailing dimensions over which neither bound varies share one slope and intercept
  let nOuter = dims.length
  while (nOuter > 0 && minStride[nOuter - 1] === 0 && maxStride[nOuter - 1] === 0) nOuter--
  const inner = dims.slice(nOuter).reduce((a, b) => a * b, 1)
  const out = new Float32Array(array.length)
  const idx = new Array(nOuter).fill(0)
  for (let base = 0; base < array.length; base += inner) {
    let iMin = 0
    let iMax = 0
    for (let k = 0; k < nOuter; k++) {
      iMin += idx[k] * minStride[k]
      iMax += idx[k] * maxStride[k]
    }
    const rmin = image_min.array[iMin]
    const slope = (image_max.array[iMax] - rmin) / (hi - lo)
    const inter = rmin - lo * slope
    for (let j = base; j < base + inner; j++) out[j] = array[j] * slope + inter
    for (let k = nOuter - 1; k >= 0 && ++idx[k] === dims[k]; k--) idx[k] = 0
  }
  return out
}

function img2nii(root, scope, image) {
  // the NetCDF reader assumes unsigned byte and signed short/int
  const signtype = hdf5.findAttribute(image, 'signtype')
  if (typeof signtype === 'string') {
    image.array = withSign(image.array, signtype.startsWith('unsigned'))
  }
  // libminc defaults a missing image-min/image-max to 0/1
  // libminc uses image-min/max only when both exist; otherwise the real range is 0..1
  let image_min = hdf5.findDataset(scope, 'image-min')
  let image_max = hdf5.findDataset(scope, 'image-max')
  if ((image_min && !image_min.array) || (image_max && !image_max.array)) {
    throw new Error('image-min/max data missing (truncated file?)')
  }
  if (!image_min?.array || !image_max?.array) {
    image_min = { array: [0], dims: [] }
    image_max = { array: [1], dims: [] }
  }
  var header = {}
  var tmp = hdf5.findAttribute(image, 'dimorder')
  if (typeof tmp !== 'string') {
    throw new Error("Can't find dimension order.")
  }
  header.order = tmp.split(',')
  header.order.forEach(function (dimname, i) {
    var dim = hdf5.findDataset(root, dimname)
    if (!dim) {
      // a dimension variable is optional (e.g. MINC1 vector_dimension, rawtominc time): use libminc defaults
      header[dimname] = { space_length: image.dims[i], step: 1, start: 0, direction_cosines: DEFAULT_COSINES[dimname] }
      return
    }
    header[dimname] = {}
    const spacing = hdf5.findAttribute(dim, 'spacing') ?? 'regular__'
    if (spacing === 'irregular') {
      // irregular time (dynamic PET frames) is fine; only spatial axes need a fixed step
      if (dimname.endsWith('space')) {
        throw new Error('Irregular spacing not supported.')
      }
      console.warn(`${dimname} is irregularly spaced; NIfTI cannot store its coordinates, so they are dropped`)
    } else if (spacing !== 'regular__') {
      console.warn(`Invalid spacing declaration: ${spacing}; assuming regular`)
    }
    tmp = hdf5.findAttribute(dim, 'step')
    if (!tmp) {
      tmp = Float32Array.of(1)
    }
    header[dimname].step = tmp[0]

    tmp = hdf5.findAttribute(dim, 'start')
    if (!tmp) {
      tmp = Float32Array.of(0)
    }
    header[dimname].start = tmp[0]

    header[dimname].space_length = image.dims[i]
    tmp = hdf5.findAttribute(dim, 'direction_cosines')
    if (tmp) {
      header[dimname].direction_cosines = tmp
    } else {
      header[dimname].direction_cosines = DEFAULT_COSINES[dimname]
    }
  })
  let new_abuf = image.array
  let slope = 1
  let inter = 0
  const isRGB = hdf5.isRgbVolume(header, image)
  const isFloat = new_abuf instanceof Float32Array || new_abuf instanceof Float64Array
  if (isRGB) {
    // vector_dimension varies fastest, so voxels are already interleaved RGB24
    header.order.pop()
  } else if (header.order.includes('vector_dimension')) {
    throw new Error('Only RGB vector_dimension is supported.')
  } else if (!isFloat) {
    // values outside valid_range are invalid: clamp as nibabel does (libminc leaves them unclamped)
    const [lo, hi] = validRange(image)
    const [typeLo, typeHi] = typeRange(new_abuf)
    if (lo > typeLo || hi < typeHi) {
      for (let i = 0; i < new_abuf.length; i++) {
        new_abuf[i] = new_abuf[i] < lo ? lo : new_abuf[i] > hi ? hi : new_abuf[i]
      }
    }
    if (image_min.array.length > 1 || image_max.array.length > 1) {
      // NIfTI has one scl_slope/scl_inter per file, so varying scaling is applied here to float32
      new_abuf = scaleToFloat(new_abuf, image.dims, header.order, image_min, image_max, lo, hi)
    } else {
      // one global mapping from valid_range to [image-min, image-max] fits NIfTI scl_slope/scl_inter
      slope = (image_max.array[0] - image_min.array[0]) / (hi - lo)
      inter = image_min.array[0] - lo * slope
      if (slope === 0) {
        // NIfTI ignores scl_inter when scl_slope is 0, so encode a constant image as 0 * 1 + inter
        new_abuf.fill(0)
        slope = 1
      }
    }
  }
  return [header, new_abuf, isRGB, slope, inter]
}

function getAffine(spaces) {
  // This is a direct translation of the nibabel Python code, and retains the MIT license
  // https://github.com/nipy/nibabel/blob/84294f4e05e0f10f9cc64d3474f94ad3e243f682/nibabel/minc1.py#L94
  // Filter only spatial dimensions (names ending with 'space')
  const spatial = spaces.filter((item) => item.name.endsWith('space'))
  const nspatial = spatial.length
  if (nspatial !== 3) {
    throw new Error('This MINC file does not have 3 spatial dimensions.')
  }
  // Create an identity matrix for the rotation matrix (nspatial x nspatial)
  let rotMat = Array(nspatial)
    .fill(null)
    .map((_, i) => {
      let row = Array(nspatial).fill(0)
      row[i] = 1
      return row
    })
  // Initialize arrays for steps and starts with default values
  let steps = new Array(nspatial).fill(0)
  let starts = new Array(nspatial).fill(0)
  // Fill in the rotation matrix columns and record steps and starts.
  for (let i = 0; i < nspatial; i++) {
    const dim = spatial[i]
    // Use provided direction_cosines or a default if needed.
    const dcos = dim.direction_cosines || /* default_dir_cos[dim.name] */ [0, 0, 0]
    // Replace column i in rotMat with the direction cosines:
    for (let j = 0; j < nspatial; j++) {
      rotMat[j][i] = dcos[j]
    }
    // Use provided step and start values or defaults (1.0 and 0.0, respectively)
    steps[i] = typeof dim.step !== 'undefined' ? dim.step : 1.0
    starts[i] = typeof dim.start !== 'undefined' ? dim.start : 0.0
  }
  // Compute the origin: a dot product of rotMat and starts vector.
  // For each row in rotMat, sum( rotMat[i][j] * starts[j] ) gives origin[i]
  let origin = new Array(nspatial).fill(0)
  for (let i = 0; i < nspatial; i++) {
    let sum = 0
    for (let j = 0; j < nspatial; j++) {
      sum += rotMat[i][j] * starts[j]
    }
    origin[i] = sum
  }
  // Build the affine matrix as an identity matrix of size (nspatial+1) x (nspatial+1)
  let aff = Array(nspatial + 1)
    .fill(null)
    .map((_, i) => {
      let row = Array(nspatial + 1).fill(0)
      row[i] = 1
      return row
    })
  // Multiply each column of rotMat by the corresponding step value and insert into aff.
  for (let i = 0; i < nspatial; i++) {
    for (let j = 0; j < nspatial; j++) {
      aff[j][i] = rotMat[j][i] * steps[i]
    }
  }
  // Place the origin in the last column (excluding the bottom-right element)
  for (let i = 0; i < nspatial; i++) {
    aff[i][nspatial] = origin[i]
  }
  return aff
}

export async function mnc2nii(inBuffer, isVerbose = false) {
  const arrayBuff =
    // always copy: readers byte-swap and clamp in place, which must not alter the caller's buffer
    inBuffer instanceof ArrayBuffer
      ? inBuffer.slice(0)
      : inBuffer.buffer.slice(inBuffer.byteOffset, inBuffer.byteOffset + inBuffer.byteLength)
  const dataView = new DataView(arrayBuff)
  const signature = dataView.getUint32(0, false) // false for big-endian
  let root
  if (signature === 0x89484446) {
    root = await hdf5.hdf5Reader(arrayBuff, isVerbose)
  } else if (signature === 0x43444601) {
    root = cdf.netcdfReader(arrayBuff, isVerbose)
  } else {
    throw new Error('Not a valid MINC format file (signature is not HDF or CDF).')
  }
  // MINC2 may hold reduced-resolution copies (image/1, ...); image/0 is full resolution
  const scope =
    ['minc-2.0', 'image', '0'].reduce((link, name) => link?.children.find((c) => c.name === name), root) ?? root
  var image = hdf5.findDataset(scope, 'image')
  if (!image?.array) {
    throw new Error("Can't find image data.")
  }
  let [header_text, img, isRGB, slope, inter] = img2nii(root, scope, image)
  // n.b. NIFTI dimension order: first dimensions change fastest on disk, MINC is reverse
  const fastestFirst = header_text.order
    .slice()
    .reverse()
    .map((key) => ({ name: key, ...header_text[key] }))
  const isSpatial = (d) => d.name.endsWith('space')
  const spatial = fastestFirst.filter(isSpatial)
  // NIfTI wants x, y, z before time; only possible if time varies slowest
  if (!fastestFirst.slice(0, spatial.length).every(isSpatial)) {
    throw new Error('A non-spatial dimension varies faster than a spatial one.')
  }
  // 2D MINC omits singleton spatial dimensions; restore them so NIfTI keeps 3 spatial axes
  const names = Object.keys(DEFAULT_COSINES)
  const cosines = (name) => spatial.find((d) => d.name === name)?.direction_cosines
  const missing = names
    .filter((name) => !cosines(name))
    .map((name, _, absent) => {
      // with one axis absent, its direction is the right-handed normal of the other two (x = y × z, cyclic)
      const k = names.indexOf(name)
      const [a, b] = [cosines(names[(k + 1) % 3]), cosines(names[(k + 2) % 3])]
      const direction_cosines =
        absent.length === 1
          ? [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
          : DEFAULT_COSINES[name]
      return { name, space_length: 1, step: 1, start: 0, direction_cosines }
    })
  const spaces = [...spatial, ...missing, ...fastestFirst.slice(spatial.length)]
  const hdr = new nifti.NIFTI1()
  hdr.affine = getAffine(spaces)
  hdr.littleEndian = true
  hdr.dims = [0, 0, 0, 0, 0, 0, 0, 0] // Default row/column/slice/volume dimensions
  // NIfTI-1 stores at most 7 dims as int16
  if (spaces.length > 7 || spaces.some((d) => d.space_length > 32767)) {
    throw new Error('Image exceeds NIfTI-1 limits (7 dims of at most 32767).')
  }
  hdr.dims[0] = spaces.length
  for (let i = 0; i < spaces.length; i++) {
    hdr.dims[i + 1] = spaces[i].space_length
  }
  hdr.datatypeCode = isRGB ? 128 : NIFTI_TYPES.get(img.constructor) // 128 = DT_RGB24
  hdr.numBitsPerVoxel = isRGB ? 24 : 8 * img.BYTES_PER_ELEMENT
  hdr.pixDims = [0, 1, 1, 1, 1, 0, 0, 0] // Default voxel size
  for (let i = 0; i < spaces.length; i++) {
    hdr.pixDims[i + 1] = Math.abs(spaces[i].step)
  }
  hdr.vox_offset = 352 // Standard offset
  hdr.scl_slope = slope
  hdr.scl_inter = inter
  hdr.sform_code = 1 // NIFTI_XFORM_SCANNER_ANAT
  hdr.magic = 'n+1'
  const nbytes = hdr.dims.slice(1, hdr.dims[0] + 1).reduce((acc, dim) => acc * dim, hdr.numBitsPerVoxel / 8)
  if (img.byteLength !== nbytes) {
    throw new Error(`Expected ${nbytes} bytes, got ${img.byteLength}`)
  }
  const hdrBuffer = hdr.toArrayBuffer()
  // Merge header and voxel data
  const niftiData = new Uint8Array(hdrBuffer.byteLength + img.byteLength)
  niftiData.set(new Uint8Array(hdrBuffer), 0)
  niftiData.set(new Uint8Array(img.buffer, img.byteOffset, img.byteLength), hdrBuffer.byteLength)
  return niftiData
}
