import { useState } from 'react';
import { CalibrationCanvas } from './components/CalibrationCanvas';
import { StagingScene } from './components/StagingScene';
import type { SceneCalibration } from './lib/calibration';
import './App.css';

interface Staged {
  calibration: SceneCalibration;
  imageUrl: string;
}

export default function App() {
  const [staged, setStaged] = useState<Staged | null>(null);

  return (
    <div className="app">
      <header>
        <h1>Virtual Staging · shop-the-look</h1>
        <span className="tag">compositing · no diffusion</span>
      </header>
      {staged ? (
        <StagingScene
          calibration={staged.calibration}
          imageUrl={staged.imageUrl}
          onBack={() => setStaged(null)}
        />
      ) : (
        <CalibrationCanvas
          onCalibrated={(calibration, imageUrl) => setStaged({ calibration, imageUrl })}
        />
      )}
    </div>
  );
}
