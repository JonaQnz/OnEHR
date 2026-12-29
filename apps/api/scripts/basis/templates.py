"""Generate local history OPTs from the project's own encounter skeleton."""
from copy import deepcopy
from pathlib import Path
import json
import uuid
import xml.etree.ElementTree as ET

here = Path(__file__).resolve().parent
bundles = here.parents[3] / 'examples' / 'bundles'
ns = 'http://schemas.openehr.org/v1'
ET.register_namespace('', ns)
ET.register_namespace('xsi', 'http://www.w3.org/2001/XMLSchema-instance')
q = '{' + ns + '}'


def terms(parent, code, text):
    node = ET.SubElement(parent, q+'term_definitions', code=code)
    for name in ('text', 'description'):
        ET.SubElement(node, q+'items', id=name).text = text


def build(slug, spec):
    root = ET.parse(bundles/'trinken'/'onehr_trinken.v1.opt.xml').getroot()
    template = 'onehr_' + slug + '.v1'
    root.find('./{*}uid/{*}value').text = str(uuid.uuid5(uuid.NAMESPACE_URL, 'urn:onehr:' + template))
    for node in root.findall('.//{*}template_id/{*}value') + root.findall('./{*}concept'):
        node.text = template
    desc = root.find(q+'description')
    de, en = desc.findall(q+'details')
    desc.remove(en)
    de.find(q+'purpose').text = spec['description']
    composition = root.find(q+'definition')
    for item in composition.findall('./{*}term_definitions[@code="at0000"]/{*}items'):
        item.text = spec['title']
    entry = root.find('.//{*}children[{*}rm_type_name="EVALUATION"]')
    entry.find('./{*}archetype_id/{*}value').text = 'openEHR-EHR-EVALUATION.onehr_' + slug + '.v0'
    items = entry.find('.//{*}attributes[{*}rm_attribute_name="items"]')
    prototypes = items.findall(q+'children')
    for node in prototypes:
        items.remove(node)
    for term in entry.findall(q+'term_definitions'):
        entry.remove(term)
    terms(entry, 'at0000', spec['section'])
    terms(entry, 'at0001', 'Anamnese')
    for group in [spec['rows'], *spec['details'].values()]:
        for row in group:
            for field in row:
                number, _, label, kind, required = (field+[None, None])[:5]
                code = f'at{number:04}'
                terms(entry, code, label)
                node = deepcopy(prototypes[2 if isinstance(kind, list) else 1 if kind == 'date' else 0])
                node.find(q+'node_id').text = code
                node.find('./{*}occurrences/{*}lower').text = '1' if required else '0'
                if isinstance(kind, list):
                    codes = node.find('.//{*}code_list/..')
                    for child in codes.findall(q+'code_list'):
                        codes.remove(child)
                    for index, option in enumerate(kind):
                        option_code = f'at{number*100+index:04}'
                        ET.SubElement(codes, q+'code_list').text = option_code
                        terms(entry, option_code, option)
                items.insert(list(items).index(items.find(q+'cardinality')), node)
    out = bundles/slug
    out.mkdir(exist_ok=True)
    ET.indent(root)
    ET.ElementTree(root).write(out/(template+'.opt.xml'), encoding='utf-8')


for name, data in json.loads((here/'catalogue.json').read_text()).items():
    build(name, data)
