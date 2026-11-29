import { IntlProvider } from 'react-intl';
import { FormElementsEdit } from 'react-form-builder2';
import { DESIGNER_LOCALE, designerMessages } from '../designerLocale';

export function FieldPropertiesEditor({
  element,
  items,
  onUpdate,
}: {
  element: any;
  items: any[];
  onUpdate: (updated: any) => void;
}) {
  return (
    <IntlProvider locale={DESIGNER_LOCALE} messages={designerMessages}>
      <FormElementsEdit
        key={element.id}
        element={element}
        updateElement={onUpdate}
        preview={{ state: { data: items } }}
        showCorrectColumn={false}
        files={[]}
      />
    </IntlProvider>
  );
}
