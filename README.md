# minc-loader

The minc-loader is a NiiVue plugin that converts [MINC format](https://en.wikibooks.org/wiki/MINC/SoftwareDevelopment/MINC2.0_File_Format_Reference) .mnc volumes into NIfTI volumes. It adapts code from [brainbrowser](https://github.com/aces/brainbrowser) library to read .mnc files (stored in both the older NetCDF and the more recent HDF5 structures). 

## Usage

`src/minc2nii.js` is a command-line converter; `bun run test` runs the regression tests, and `bun run dev` serves the [live demo](https://rordenlab.github.io/minc-loader/) (NiiVue 1.0 API) locally with hot reloading.

```
git clone https://github.com/rordenlab/minc-loader.git
cd minc-loader
bun install
bun run test
node ./src/minc2nii.js ./tests/testData/ax2.mnc
bun run dev
```

Register the loader with `nv.useLoader(mnc2nii, 'mnc', 'nii')`; see `src/main.js`.

## Links

 - [mnc2nii.py](https://github.com/neurolabusc/mnc2nii.py) provides a Python nibabel conversion script and sample images.
 - [brainbrowser](https://github.com/aces/brainbrowser) code for hdf5 and netcdf reading is used here.
 - [nii2mnc](https://bic-mni.github.io/man-pages/man/nii2mnc.html) command line tool to convert NIfTI images to MINC (e.g. `Original`->`In`)
 - [mnc2nii](https://bic-mni.github.io/man-pages/man/mnc2nii.html) reference command line tool to convert MINC images to NIfTI (e.g. `In`->`Ref`)
 - [mincconvert](https://bic-mni.github.io/man-pages/man/mincconvert.html) command line tool for converting between MINC1 (netcdf) and MINC2 (HDF5) formats.
 - [minc2.py](https://github.com/nipy/nibabel/blob/84294f4e05e0f10f9cc64d3474f94ad3e243f682/nibabel/minc2.py#L144) nibabel Python class for reading MINC2 (HDF5) images.
 - [minc1.py](https://github.com/nipy/nibabel/blob/84294f4e05e0f10f9cc64d3474f94ad3e243f682/nibabel/minc1.py) nibabel Python class for reading MINC1 (netcdf) images.
 - [minc_to_nifti.py](https://gist.github.com/ofgulban/46d5c51ea010611cbb53123bb5906ca9) is a minimal nibabel wrapper for converting MINC images to NIfTI, but unlike `mnc2nii.py` it does not preserve details such as the spatial transformation affine matrix.

## License

AGPL-3.0-or-later (see [LICENSE](LICENSE)), inherited from the [BrainBrowser](https://github.com/aces/brainbrowser) code in `src/lib/hdf5.js` and `src/lib/cdf.js` (Copyright (C) 2016 The Royal Institution for the Advancement of Learning, McGill University). `getAffine` in `src/lib/loader.js` is translated from [nibabel](https://github.com/nipy/nibabel) (MIT). Full notices for these and the NiiVue and nifti-reader-js code bundled in the demo are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Because of this, any application that bundles this loader is a combined work under the AGPL; NiiVue itself remains BSD-2-Clause.
