import { t } from './i18n';
import React from 'react';
import TextAreaAutosize from 'react-textarea-autosize';
import DynamicOptionList from './dynamic-option-list';
import { get } from './stores/requests';
import ID from './UUID';
import IntlMessages from './language-provider/IntlMessages';
import { isStaticContentElement, isValueFieldElement, elementHasOptions, textInputLabel } from './element-kinds';

export default class FormElementsEdit extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      element: this.props.element,
      data: this.props.data,
      dirty: false,
    };
  }

  toggleRequired() {
    // const this_element = this.state.element;
  }

  editElementProp(elemProperty, targProperty, e) {
    // elemProperty could be content or label
    // targProperty could be value or checked
    const this_element = this.state.element;
    this_element[elemProperty] = e.target[targProperty];

    this.setState({
      element: this_element,
      dirty: true,
    }, () => {
      if (targProperty === 'checked') { this.updateElement(); }
    });
  }

  updateElement() {
    const this_element = this.state.element;
    // to prevent ajax calls with no change
    if (this.state.dirty) {
      this.props.updateElement.call(this.props.preview, this_element);
      this.setState({ dirty: false });
    }
  }

  addOptions() {
    const optionsApiUrl = document.getElementById('optionsApiUrl').value;
    if (optionsApiUrl) {
      get(optionsApiUrl).then(data => {
        this.props.element.options = [];
        const { options } = this.props.element;
        data.forEach(x => {
          // eslint-disable-next-line no-param-reassign
          x.key = ID.uuid();
          options.push(x);
        });
        const this_element = this.state.element;
        this.setState({
          element: this_element,
          dirty: true,
        });
      });
    }
  }

  getUIOptions({ type, binding } = {}) {
    const rm = binding?.rmType || '';
    // One answer cannot hold two limits, so an interval has no other input.
    if (type === 'input-interval') return [{ value: 'TextInput', label: textInputLabel(type) }];
    if (rm === 'DV_DATE_TIME' || rm === 'DV_DATE' || rm === 'DV_TIME') {
      return [
        { value: 'DatePicker', label: t('Datum / Uhrzeit') }
      ];
    }
    if (rm === 'DV_BOOLEAN') {
      return [
        { value: 'Checkboxes', label: t('Kontrollkästchen') },
        { value: 'RadioButtons', label: t('Optionsfelder') },
        { value: 'Dropdown', label: t('Auswahlliste') }
      ];
    }
    if (rm === 'DV_QUANTITY' || rm === 'DV_PROPORTION' || rm === 'DV_COUNT' || rm.includes('INTEGER')) {
      return [
        { value: 'NumberInput', label: t('Zahlenfeld') },
        { value: 'Range', label: t('Schieberegler') },
        { value: 'Rating', label: t('Sterne') },
        { value: 'Dropdown', label: t('Auswahlliste') }
      ];
    }
    if (rm === 'DV_ORDINAL' || rm === 'DV_SCALE') {
      return [
        { value: 'Dropdown', label: t('Auswahlliste') },
        { value: 'RadioButtons', label: t('Optionsfelder') },
        { value: 'Range', label: t('Schieberegler') },
        { value: 'Rating', label: t('Sterne') }
      ];
    }
    if (rm === 'CODE_PHRASE') {
      return [
        { value: 'Dropdown', label: t('Auswahlliste') },
        { value: 'RadioButtons', label: t('Optionsfelder') },
        { value: 'Checkboxes', label: t('Kontrollkästchen') },
        { value: 'Tags', label: t('Schlagwörter') }
      ];
    }
    return [
      { value: 'TextInput', label: textInputLabel(type) },
      { value: 'TextArea', label: t('Mehrzeiliger Text') },
      { value: 'Dropdown', label: t('Auswahlliste') },
      { value: 'RadioButtons', label: t('Optionsfelder') },
      { value: 'Checkboxes', label: t('Kontrollkästchen') },
      { value: 'Tags', label: t('Schlagwörter') }
    ];
  }

  render() {
    if (this.state.dirty) {
      this.props.element.dirty = true;
    }

    const this_checked = this.props.element.hasOwnProperty('required') ? this.props.element.required : false;
    const this_read_only = this.props.element.hasOwnProperty('readOnly') ? this.props.element.readOnly : false;
    const this_default_today = this.props.element.hasOwnProperty('defaultToday') ? this.props.element.defaultToday : false;
    const this_show_time_select = this.props.element.hasOwnProperty('showTimeSelect') ? this.props.element.showTimeSelect : false;
    const this_show_time_select_only = this.props.element.hasOwnProperty('showTimeSelectOnly') ? this.props.element.showTimeSelectOnly : false;
    const this_show_time_input = this.props.element.hasOwnProperty('showTimeInput') ? this.props.element.showTimeInput : false;
    const this_checked_inline = this.props.element.hasOwnProperty('inline') ? this.props.element.inline : false;
    const this_checked_bold = this.props.element.hasOwnProperty('bold') ? this.props.element.bold : false;
    const this_checked_italic = this.props.element.hasOwnProperty('italic') ? this.props.element.italic : false;
    const this_checked_center = this.props.element.hasOwnProperty('center') ? this.props.element.center : false;
    const this_checked_page_break = this.props.element.hasOwnProperty('pageBreakBefore') ? this.props.element.pageBreakBefore : false;
    const this_checked_alternate_form = this.props.element.hasOwnProperty('alternateForm') ? this.props.element.alternateForm : false;

    const {
      canHavePageBreakBefore, canHaveAlternateForm, canHaveDisplayHorizontal, canHaveOptionCorrect, canHaveOptionValue,
    } = this.props.element;
    const canHaveImageSize = (this.state.element.element === 'Image' || this.state.element.element === 'Camera');

    const this_files = (this.props.files && this.props.files.length) ? this.props.files : [];
    if (this_files.length < 1 || (this_files.length > 0 && this_files[0].id !== '')) {
      this_files.unshift({ id: '', file_name: '' });
    }

    const hideDefault = this.props.element.hideDefaultProperties === true;

    return (
      <div className="inspector-form-container" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
        
        {/* ── Section: Display Type ── */}
        { this.props.element.custom_metadata?.type && !hideDefault && (
          <div className="inspector-section">
            <div className="inspector-section-title">
              <span className="section-emoji">🎨</span> {t('Darstellung')}
            </div>
            <div className="inspector-field-group">
              <label>{t('Eingabeart')}</label>
              <select
                className="inspector-select"
                value={this.state.element.element}
                onChange={(e) => {
                  const newElementType = e.target.value;
                  const this_element = this.state.element;
                  this_element.element = newElementType;
                  
                  if (['Dropdown', 'Checkboxes', 'RadioButtons', 'Tags'].includes(newElementType) && (!this_element.options || this_element.options.length === 0)) {
                    this_element.options = [
                      { value: 'option_1', text: 'Option 1', key: `opt_${Math.random().toString(36).substr(2, 9)}` },
                      { value: 'option_2', text: 'Option 2', key: `opt_${Math.random().toString(36).substr(2, 9)}` }
                    ];
                  }
                  
                  if (!['Dropdown', 'Checkboxes', 'RadioButtons', 'Tags'].includes(newElementType)) {
                    delete this_element.options;
                  }
                  
                  if (!['NumberInput', 'Range', 'Rating'].includes(newElementType)) {
                    delete this_element.min_value;
                    delete this_element.max_value;
                    delete this_element.step;
                    delete this_element.default_value;
                  }

                  if (['TextInput', 'TextArea', 'Dropdown', 'Checkboxes', 'RadioButtons', 'Tags', 'NumberInput', 'Range', 'Rating'].includes(newElementType)) {
                    this_element.canHaveAnswer = true;
                    this_element.canReadOnly = true;
                    this_element.canHavePageBreakBefore = true;
                    this_element.canHaveAlternateForm = true;
                    this_element.canHaveOptionValue = true;
                    this_element.readOnly = this_element.readOnly ?? false;
                    this_element.required = this_element.required ?? false;
                  }

                  this.setState({ element: this_element, dirty: true }, () => {
                    this.updateElement();
                  });
                }}
              >
                {this.getUIOptions(this.props.element.custom_metadata).map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* ── Section: openEHR Constraints ── */}
        { ['DV_QUANTITY', 'DV_INTERVAL<DV_QUANTITY>'].includes(this.props.element.custom_metadata?.binding?.rmType) && !hideDefault && (
          <div className="inspector-section">
            <div className="inspector-section-title">
              <span className="section-emoji">📏</span> {t('Vorgaben aus openEHR')}
            </div>
            <div className="inspector-field-group">
              <label>{t('Erlaubte Einheiten')}</label>
              { (!this.props.element.custom_metadata.unitOptions || this.props.element.custom_metadata.unitOptions.length === 0) ? (
                <div style={{ fontSize: '0.8rem', color: '#ef4444', marginTop: '0.25rem', padding: '0.5rem', backgroundColor: '#fef2f2', borderRadius: '4px', border: '1px solid #fecaca' }}>
                  {t('⚠ Keine erlaubte Einheit gefunden.')}<br/>{t('Bitte unten eine Einheit manuell hinzufügen.')}
                </div>
              ) : (
                <table style={{ width: '100%', fontSize: '0.8rem', textAlign: 'left', borderCollapse: 'collapse', marginTop: '0.5rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>
                      <th style={{ padding: '4px' }}>{t('Einheit')}</th>
                      <th style={{ padding: '4px' }}>Min</th>
                      <th style={{ padding: '4px' }}>Max</th>
                      <th style={{ padding: '4px' }}>{t('Stellen')}</th>
                      <th style={{ padding: '4px' }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {this.props.element.custom_metadata.unitOptions.map((opt, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '4px', fontWeight: 'bold' }}>{opt.unit}</td>
                        <td style={{ padding: '4px' }}>{opt.min ?? '-'}</td>
                        <td style={{ padding: '4px' }}>{opt.max ?? '-'}</td>
                        <td style={{ padding: '4px' }}>{opt.precision ?? '-'}</td>
                        <td style={{ padding: '4px', textAlign: 'right' }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-link text-danger p-0"
                            style={{ fontSize: '0.75rem', cursor: 'pointer', border: 'none', background: 'none' }}
                            onClick={() => {
                              const this_element = this.state.element;
                              this_element.custom_metadata.unitOptions.splice(i, 1);
                              this.setState({ element: this_element, dirty: true }, () => this.updateElement());
                            }}
                          >
                            ✕
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.6rem' }}>
                <input
                  type="text"
                  id="new_unit_input"
                  className="inspector-input"
                  placeholder={t('z. B. {example}', { example: 'cm, kg, m' })}
                  style={{ flex: 1, fontSize: '0.8rem' }}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  style={{ fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                  onClick={() => {
                    const inputEl = document.getElementById('new_unit_input');
                    const val = inputEl ? inputEl.value.trim() : '';
                    if (val) {
                      const this_element = this.state.element;
                      if (!this_element.custom_metadata.unitOptions) {
                        this_element.custom_metadata.unitOptions = [];
                      }
                      this_element.custom_metadata.unitOptions.push({ unit: val });
                      if (inputEl) inputEl.value = '';
                      this.setState({ element: this_element, dirty: true }, () => this.updateElement());
                    }
                  }}
                >
                  {t('+ Einheit')}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Section: Label & Text ──
            LineBreak has no text of any kind (see formBuilderAdapter.ts's
            LineBreak branch - it reads none of label/content/placeholder/
            description), so the whole section is skipped for it rather
            than showing inputs that silently do nothing. */}
        { !hideDefault && this.state.element.element !== 'LineBreak' && (
          <div className="inspector-section">
            <div className="inspector-section-title">
              <span className="section-emoji">✏️</span> {t('Beschriftung')}
            </div>
            {/* Header/Paragraph render `content`, not `label` (see
                formBuilderAdapter.ts's mapItemOrRowToLayoutNode) - editing
                "Field Label" here used to silently do nothing visible,
                since nothing downstream reads a static element's label. */}
            { isStaticContentElement(this.state.element.element) ? (
              <div className="inspector-field-group">
                <label>{this.state.element.element === 'Header' ? 'Heading Text' : 'Paragraph Text'}</label>
                {this.state.element.element === 'Header' ? (
                  <input
                    type="text"
                    className="inspector-input"
                    defaultValue={this.props.element.content || ''}
                    onBlur={this.updateElement.bind(this)}
                    onChange={this.editElementProp.bind(this, 'content', 'value')}
                  />
                ) : (
                  <TextAreaAutosize
                    className="inspector-input"
                    minRows={3}
                    defaultValue={this.props.element.content || ''}
                    onBlur={this.updateElement.bind(this)}
                    onChange={this.editElementProp.bind(this, 'content', 'value')}
                  />
                )}
              </div>
            ) : (
              <div className="inspector-field-group">
                <label>{t('Bezeichnung')}</label>
                <input
                  type="text"
                  className="inspector-input"
                  defaultValue={this.props.element.label || this.props.element.text}
                  onBlur={this.updateElement.bind(this)}
                  onChange={this.editElementProp.bind(this, 'label', 'value')}
                />
              </div>
            )}

            {/* Neither input applies to a static-content element (already
                excluded above), nor to a structural container (FieldSet/
                Row) - the adapter never reads placeholder/description for
                those either, so they'd be more dead inputs. */}
            { isValueFieldElement(this.state.element.element)
              && !['Checkboxes', 'RadioButtons', 'Range', 'Rating'].includes(this.state.element.element) && (
              <div className="inspector-field-group">
                <label>{t('Platzhalter')}</label>
                <input
                  type="text"
                  className="inspector-input"
                  placeholder={t('z. B. Bitte auswählen …')}
                  defaultValue={this.props.element.placeholder || ''}
                  onBlur={this.updateElement.bind(this)}
                  onChange={this.editElementProp.bind(this, 'placeholder', 'value')}
                />
              </div>
            )}

            { isValueFieldElement(this.state.element.element) && (
              <div className="inspector-field-group">
                <label>{t('Hilfetext')}</label>
                <textarea
                  className="inspector-input"
                  rows={2}
                  style={{ resize: 'vertical', minHeight: '48px' }}
                  placeholder={t('Steht beim Ausfüllen unter dem Feld')}
                  defaultValue={this.props.element.description || ''}
                  onBlur={this.updateElement.bind(this)}
                  onChange={this.editElementProp.bind(this, 'description', 'value')}
                />
              </div>
            )}
          </div>
        )}

        {/* ── Section: Behavior ──
            Required/Read-only/Hidden all only mean something for a real
            value field - confirmed dead for FieldSet/Row (the adapter's
            mapItemOrRowToLayoutNode never reads them) and for Button
            (type 'button' is a NON_FIELD_TYPE in form-runtime, excluded
            from validation/collection entirely). */}
        { isValueFieldElement(this.state.element.element) && !hideDefault && (
          <div className="inspector-section">
            <div className="inspector-section-title">
              <span className="section-emoji">⚙️</span> {t('Verhalten')}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              <label className="inspector-checkbox-row">
                <input 
                  type="checkbox" 
                  checked={this_checked} 
                  onChange={this.editElementProp.bind(this, 'required', 'checked')} 
                />
                <span className="inspector-checkbox-label">
                  {t('Pflichtfeld')} { this.props.element.custom_metadata?.binding ? <span style={{ fontSize: '0.65rem', color: '#94a3b8', fontStyle: 'italic', fontWeight: 400 }}>(openEHR)</span> : '' }
                </span>
              </label>

              <label className="inspector-checkbox-row">
                <input 
                  type="checkbox" 
                  checked={this_read_only} 
                  onChange={this.editElementProp.bind(this, 'readOnly', 'checked')} 
                />
                <span className="inspector-checkbox-label">{t('Nur lesen')}</span>
              </label>

              <label className="inspector-checkbox-row">
                <input 
                  type="checkbox" 
                  checked={this.props.element.hidden || false} 
                  onChange={this.editElementProp.bind(this, 'hidden', 'checked')} 
                />
                <span className="inspector-checkbox-label">{t('Zunächst ausgeblendet')}</span>
              </label>
            </div>
          </div>
        )}

        {/* ── Section: Scale / Range ── */}
        { this.state.element.element === 'Range' && !hideDefault && (
          <div className="inspector-section">
            <div className="inspector-section-title">
              <span className="section-emoji">📊</span> {t('Skala')}
            </div>
            
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.5rem' }}>
              <div className="inspector-field-group">
                <label>Min</label>
                <input type="number" className="inspector-input" placeholder="0" defaultValue={this.props.element.min_value} onBlur={this.updateElement.bind(this)} onChange={this.editElementProp.bind(this, 'min_value', 'value')} />
              </div>
              <div className="inspector-field-group">
                <label>Max</label>
                <input type="number" className="inspector-input" placeholder="100" defaultValue={this.props.element.max_value} onBlur={this.updateElement.bind(this)} onChange={this.editElementProp.bind(this, 'max_value', 'value')} />
              </div>
              <div className="inspector-field-group">
                <label>{t('Schritt')}</label>
                <input type="number" className="inspector-input" placeholder="1" defaultValue={this.props.element.step} onBlur={this.updateElement.bind(this)} onChange={this.editElementProp.bind(this, 'step', 'value')} />
              </div>
            </div>
          </div>
        )}

        {/* ── Section: Options / Choices ──
            Gated on the element type too, not just `options` being
            truthy - a non-option element can still carry a stray empty
            `options` array (e.g. left over from toolbox scaffolding),
            which showed an empty Options/Value table on elements like
            Header that never had any choices to configure. */}
        { elementHasOptions(this.state.element.element) && this.props.element.options && this.props.element.options.length > 0 && !hideDefault && (
          <div className="inspector-section" style={{ gap: '0.5rem' }}>
            <div className="inspector-section-title" style={{ marginBottom: 0 }}>
              <span className="section-emoji">📋</span> {t('Auswahlmöglichkeiten')}
            </div>
            
            <div className="inspector-options-list-wrapper">
              <DynamicOptionList 
                showCorrectColumn={false}
                canHaveOptionCorrect={false}
                canHaveOptionValue={true}
                data={this.props.preview?.state?.data || []}
                updateElement={this.props.updateElement}
                preview={this.props.preview}
                element={this.props.element}
                key={this.props.element.options.length} 
              />
            </div>
          </div>
        )}
      </div>
    );
  }
}
FormElementsEdit.defaultProps = { className: 'edit-element-fields' };
