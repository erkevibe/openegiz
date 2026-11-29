import React, { Fragment, useState, useEffect } from 'react';
import { AppPluginMeta, KeyValue } from '@grafana/data';
import { useNavigate } from 'react-router';

import { IDittoThing } from 'utils/interfaces/dittoThing';
import { PLUGIN_BASE_URL } from 'utils/data/consts';
import { deleteTwinService, getTwinService, getTwinsPaginatedService } from 'services/TwinsService';
import { deleteTwinWithChildrenService } from 'services/TwinsCompositionService';

import { ThingHeader } from 'components/Things/Info/subcomponents/ThingHeader';
import { ThingInfo } from 'components/Things/Info/ThingInfo';
import { ThingsList } from 'components/Things/List/ThingsList';

interface Parameters {
  path: string;
  id: string;
  meta: AppPluginMeta<KeyValue<any>>;
  section?: string;
}

enum Sections {
  information = 'information',
  children = 'children',
}

export function TwinInfo({ path, id, section }: Parameters) {
  const navigate = useNavigate();

  const resolveSection = (raw?: string): Sections =>
    raw && Object.values(Sections).includes(raw as Sections) ? (raw as Sections) : Sections.information;

  const [selected, setSelectedState] = useState<string>(() => resolveSection(section));
  const [twinInfo, setTwinInfo] = useState<IDittoThing>({ thingId: '', policyId: '' });

  const absolutePath = `${PLUGIN_BASE_URL}/${path}`;

  useEffect(() => {
    const next = resolveSection(section);
    if (next !== selected) {
      setSelectedState(next);
    }
  }, [section]);

  const getTwinInfoData = () => {
    getTwinService(id)
      .then((res) => setTwinInfo(res))
      .catch((err) => console.error('Error fetching twin:', err));
  };

  const handleTabChange = (newSection: string) => {
    setSelectedState(newSection);
    navigate(`${absolutePath}/${id}/${newSection}`);
  };

  useEffect(() => {
    getTwinInfoData();
  }, [id]);

  const getComponent = () => {
    switch (selected) {
      case Sections.children:
        return (
          <ThingsList
            isType={false}
            funcThings={getTwinsPaginatedService}
            funcDelete={deleteTwinService}
            funcDeleteChildren={deleteTwinWithChildrenService}
            parentId={id}
            iniCompactMode={false}
          />
        );

      case Sections.information:
      default:
        return <ThingInfo thingInfo={twinInfo} />;
    }
  };

  return (
    <Fragment>
      <ThingHeader
        thing={twinInfo}
        isType={false}
        sections={Object.values(Sections)}
        selected={selected}
        setSelected={handleTabChange}
        funcDelete={deleteTwinService}
        funcDeleteChildren={deleteTwinWithChildrenService}
        enableCopy={true}
      />
      {getComponent()}
    </Fragment>
  );
}
