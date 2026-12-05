import './style.css'
import NiiVue from '@niivue/niivue'
import { mnc2nii } from './lib/loader.js'

const nv = new NiiVue()
await nv.attachToCanvas(document.getElementById('nvCanvas'))
nv.useLoader(mnc2nii, 'mnc', 'nii')
await nv.loadVolumes([{ url: './ax.mnc' }])
