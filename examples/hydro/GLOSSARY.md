# OpenEgiz Hydro

The Kazakhstan hydropower siting, cascade optimization, satellite validation, and digital-twin simulation Reference Example built on OpenEgiz.

## Language

### River & Resource Model

**River Segment**:
An elementary ~1 km vector reach of a river network carrying elevation, slope, discharge, energy potential, and environmental or hazard attributes.
_Avoid_: River twin, segment twin, hydro node

**River Backbone**:
A continuous main-stem or tributary sequence of ordered River Segments along which elevation drops monotonically from upstream to downstream.
_Avoid_: River line, channel array, stream path

**Gross Head**:
The total vertical elevation drop between a scheme's intake and powerhouse before hydraulic friction losses.
_Avoid_: Height, drop, elevation delta

**Net Head**:
The usable hydraulic head at the turbine after subtracting conveyance and penstock friction losses from Gross Head.
_Avoid_: Effective drop, real head

**Design Discharge**:
The characteristic river flow rate (Q30 exceedance flow) used to size turbine capacity for a scheme.
_Avoid_: Average flow, peak flow, runoff

**Environmental Flow**:
The minimum discharge that must remain in the bypassed river channel to sustain aquatic ecosystems and cannot be diverted through turbines.
_Avoid_: Residual water, minimum stream, dead flow

### Siting & Cascade Optimization

**Candidate Site**:
An algorithmically synthesized hydropower scheme spanning one or more contiguous River Segments from an intake to a powerhouse, with estimated capacity, annual generation, turbine class, risk scores, and pre-feasibility economics.
_Avoid_: Point, potential twin, hot spot, pin

**Candidate Cascade**:
A non-overlapping sequence of Candidate Sites placed along a River Backbone such that no elevation drop is double-counted and hard environmental or existing-zone exclusions are respected.
_Avoid_: Cluster, river chain, site group

**Existing Plant**:
A real hydropower plant recorded in the Central Asia reference catalog (operational, planned, or retired), used both as ground truth for model validation and as a Twin source.
_Avoid_: Benchmark dot, legacy plant, reference pin

**Optimization Profile**:
A named objective and constraint preset used to synthesize country-wide Candidate Cascades—specifically Maximum Sustainable Energy, Minimum LCOE, and Strict BOKU Sustainable.
_Avoid_: Filter mode, weight preset, solver variant

### Satellite & Digital Twin Simulation

**SWOT Reach**:
A river reach tracked by the NASA SWOT satellite mission (SWORD catalog), providing periodic satellite observations of water surface elevation, width, and slope where the river is wide enough to observe.
_Avoid_: Satellite river, space gauge, remote segment

**SWOT Blind Zone**:
A river reach or Candidate Site whose channel width or topography falls outside NASA SWOT observability, explicitly marked rather than interpolated.
_Avoid_: Missing data, gap, error zone

**Hydrological Scenario**:
A water-availability regime applied to a hydropower Twin's seasonal simulation—specifically Normal, Drought (−30%), and Wet (+25%)—to stress-test generation and Environmental Flow compliance.
_Avoid_: Weather mode, What-If preset, dry/wet toggle

**Promoted Twin**:
A Candidate Site promoted by a user into a live planned-asset Twin in OpenEgiz so its seasonal Telemetry streams through MQTT, Ditto, and TimescaleDB into Grafana alongside Existing Plant Twins.
_Avoid_: Virtual plant, fake twin, draft asset
