import LazyScratchBlocks from './tw-lazy-scratch-blocks';
import {CLONE_WITH_OPCODE} from './tsc-blocks/clone-with';
import {
    IF_ELSE_IF_ELSE_OPCODE,
    WAIT_UNTIL_OR_SECONDS_OPCODE,
    DELETE_CLONES_OF_OPCODE,
    NUMBER_OF_CLONES_OF_OPCODE
} from './tsc-blocks/control';
import {
    GO_IN_FRONT_OF_OPCODE,
    GO_IN_FRONT_OF_MENU_OPCODE,
    LAYER_OPCODE
} from './tsc-blocks/looks';
import {
    LESS_OR_EQUAL_OPCODE,
    GREATER_OR_EQUAL_OPCODE,
    NOT_EQUAL_OPCODE,
    KEEP_BETWEEN_OPCODE,
    POWER_OPCODE,
    REPLACE_TEXT_OPCODE,
    LETTERS_OF_OPCODE,
    IF_THEN_ELSE_OPCODE
} from './tsc-blocks/operators';

/**
 * Connect scratch blocks with the vm
 * @param {VirtualMachine} vm - The scratch vm
 * @return {ScratchBlocks} ScratchBlocks connected with the vm
 */
export default function (vm) {
    const ScratchBlocks = LazyScratchBlocks.get();
    const jsonForMenuBlock = function (name, menuOptionsFn, colors, start) {
        return {
            message0: '%1',
            args0: [
                {
                    type: 'field_dropdown',
                    name: name,
                    options: function () {
                        // `this` is the dropdown, for menus that depend on the block they're in
                        return start.concat(menuOptionsFn(this));
                    }
                }
            ],
            inputsInline: true,
            output: 'String',
            colour: colors.secondary,
            colourSecondary: colors.secondary,
            colourTertiary: colors.tertiary,
            colourQuaternary: colors.quaternary,
            outputShape: ScratchBlocks.OUTPUT_SHAPE_ROUND
        };
    };

    const jsonForHatBlockMenu = function (hatName, name, menuOptionsFn, colors, start) {
        return {
            message0: hatName,
            args0: [
                {
                    type: 'field_dropdown',
                    name: name,
                    options: function () {
                        return start.concat(menuOptionsFn());
                    }
                }
            ],
            colour: colors.primary,
            colourSecondary: colors.secondary,
            colourTertiary: colors.tertiary,
            colourQuaternary: colors.quaternary,
            extensions: ['shape_hat']
        };
    };


    const jsonForSensingMenus = function (menuOptionsFn) {
        return {
            message0: ScratchBlocks.Msg.SENSING_OF,
            args0: [
                {
                    type: 'field_dropdown',
                    name: 'PROPERTY',
                    options: function () {
                        return menuOptionsFn();
                    }

                },
                {
                    type: 'input_value',
                    name: 'OBJECT'
                }
            ],
            output: true,
            colour: ScratchBlocks.Colours.sensing.primary,
            colourSecondary: ScratchBlocks.Colours.sensing.secondary,
            colourTertiary: ScratchBlocks.Colours.sensing.tertiary,
            colourQuaternary: ScratchBlocks.Colours.sensing.quaternary,
            outputShape: ScratchBlocks.OUTPUT_SHAPE_ROUND
        };
    };

    const soundsMenu = function () {
        let menu = [['', '']];
        if (vm.editingTarget && vm.editingTarget.sprite.sounds.length > 0) {
            menu = vm.editingTarget.sprite.sounds.map(sound => [sound.name, sound.name]);
        }
        menu.push([
            ScratchBlocks.ScratchMsgs.translate('SOUND_RECORD', 'record...'),
            ScratchBlocks.recordSoundCallback
        ]);
        return menu;
    };

    /**
     * Whose costumes a costume menu lists: the selected sprite's, except in "create clone of
     * [Ghost] with costume [ v]", where it's the sprite that gets cloned.
     * @param {?Blockly.FieldDropdown} field the dropdown
     * @returns {?RenderedTarget} the sprite
     */
    const costumeMenuTarget = function (field) {
        const menuBlock = field && field.sourceBlock_;
        const parent = menuBlock && menuBlock.getParent();
        if (parent && parent.type === CLONE_WITH_OPCODE) {
            const cloneMenuBlock = parent.getInputTargetBlock('CLONE_OPTION');
            const name = cloneMenuBlock && cloneMenuBlock.type === 'control_create_clone_of_menu' &&
                cloneMenuBlock.getFieldValue('CLONE_OPTION');
            const target = name && name !== '_myself_' && vm.runtime.getSpriteTargetByName(name);
            if (target) return target;
        }
        return vm.editingTarget;
    };

    const costumesMenu = function (field) {
        const target = costumeMenuTarget(field);
        if (target && target.getCostumes().length > 0) {
            return target.getCostumes().map(costume => [costume.name, costume.name]);
        }
        return [['', '']];
    };

    const backdropsMenu = function () {
        const next = ScratchBlocks.ScratchMsgs.translate('LOOKS_NEXTBACKDROP', 'next backdrop');
        const previous = ScratchBlocks.ScratchMsgs.translate('LOOKS_PREVIOUSBACKDROP', 'previous backdrop');
        const random = ScratchBlocks.ScratchMsgs.translate('LOOKS_RANDOMBACKDROP', 'random backdrop');
        if (vm.runtime.targets[0] && vm.runtime.targets[0].getCostumes().length > 0) {
            return vm.runtime.targets[0].getCostumes().map(costume => [costume.name, costume.name])
                .concat([[next, 'next backdrop'],
                    [previous, 'previous backdrop'],
                    [random, 'random backdrop']]);
        }
        return [['', '']];
    };

    const backdropNamesMenu = function () {
        const stage = vm.runtime.getTargetForStage();
        if (stage && stage.getCostumes().length > 0) {
            return stage.getCostumes().map(costume => [costume.name, costume.name]);
        }
        return [['', '']];
    };

    const spriteMenu = function () {
        const sprites = [];
        for (const targetId in vm.runtime.targets) {
            if (!Object.prototype.hasOwnProperty.call(vm.runtime.targets, targetId)) continue;
            if (vm.runtime.targets[targetId].isOriginal) {
                if (!vm.runtime.targets[targetId].isStage) {
                    if (vm.runtime.targets[targetId] === vm.editingTarget) {
                        continue;
                    }
                    sprites.push([vm.runtime.targets[targetId].sprite.name, vm.runtime.targets[targetId].sprite.name]);
                }
            }
        }
        return sprites;
    };

    const cloneMenu = function () {
        if (vm.editingTarget && vm.editingTarget.isStage) {
            const menu = spriteMenu();
            if (menu.length === 0) {
                return [['', '']]; // Empty menu matches Scratch 2 behavior
            }
            return menu;
        }
        const myself = ScratchBlocks.ScratchMsgs.translate('CONTROL_CREATECLONEOF_MYSELF', 'myself');
        return [[myself, '_myself_']].concat(spriteMenu());
    };

    const soundColors = ScratchBlocks.Colours.sounds;

    const looksColors = ScratchBlocks.Colours.looks;

    const motionColors = ScratchBlocks.Colours.motion;

    const sensingColors = ScratchBlocks.Colours.sensing;

    const controlColors = ScratchBlocks.Colours.control;

    const eventColors = ScratchBlocks.Colours.event;

    ScratchBlocks.Blocks.sound_sounds_menu.init = function () {
        const json = jsonForMenuBlock('SOUND_MENU', soundsMenu, soundColors, []);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.looks_costume.init = function () {
        const json = jsonForMenuBlock('COSTUME', costumesMenu, looksColors, []);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.looks_backdrops.init = function () {
        const json = jsonForMenuBlock('BACKDROP', backdropsMenu, looksColors, []);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.event_whenbackdropswitchesto.init = function () {
        const json = jsonForHatBlockMenu(
            ScratchBlocks.Msg.EVENT_WHENBACKDROPSWITCHESTO,
            'BACKDROP', backdropNamesMenu, eventColors, []);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.motion_pointtowards_menu.init = function () {
        const random = ScratchBlocks.ScratchMsgs.translate('MOTION_POINTTOWARDS_RANDOM', 'random direction');
        const mouse = ScratchBlocks.ScratchMsgs.translate('MOTION_POINTTOWARDS_POINTER', 'mouse-pointer');
        const json = jsonForMenuBlock('TOWARDS', spriteMenu, motionColors, [
            [mouse, '_mouse_'],
            [random, '_random_']
        ]);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.motion_goto_menu.init = function () {
        const random = ScratchBlocks.ScratchMsgs.translate('MOTION_GOTO_RANDOM', 'random position');
        const mouse = ScratchBlocks.ScratchMsgs.translate('MOTION_GOTO_POINTER', 'mouse-pointer');
        const json = jsonForMenuBlock('TO', spriteMenu, motionColors, [
            [random, '_random_'],
            [mouse, '_mouse_']
        ]);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.motion_glideto_menu.init = function () {
        const random = ScratchBlocks.ScratchMsgs.translate('MOTION_GLIDETO_RANDOM', 'random position');
        const mouse = ScratchBlocks.ScratchMsgs.translate('MOTION_GLIDETO_POINTER', 'mouse-pointer');
        const json = jsonForMenuBlock('TO', spriteMenu, motionColors, [
            [random, '_random_'],
            [mouse, '_mouse_']
        ]);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.sensing_of_object_menu.init = function () {
        const stage = ScratchBlocks.ScratchMsgs.translate('SENSING_OF_STAGE', 'Stage');
        const json = jsonForMenuBlock('OBJECT', spriteMenu, sensingColors, [
            [stage, '_stage_']
        ]);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.sensing_of.init = function () {
        const blockId = this.id;
        const blockType = this.type;

        // Get the sensing_of block from vm.
        let defaultSensingOfBlock;
        const blocks = vm.runtime.flyoutBlocks._blocks;
        Object.keys(blocks).forEach(id => {
            const block = blocks[id];
            if (id === blockType || (block && block.opcode === blockType)) {
                defaultSensingOfBlock = block;
            }
        });

        // Function that fills in menu for the first input in the sensing block.
        // Called every time it opens since it depends on the values in the other block input.
        const menuFn = function () {
            const stageOptions = [
                [ScratchBlocks.Msg.SENSING_OF_BACKDROPNUMBER, 'backdrop #'],
                [ScratchBlocks.Msg.SENSING_OF_BACKDROPNAME, 'backdrop name'],
                [ScratchBlocks.Msg.SENSING_OF_VOLUME, 'volume']
            ];
            const spriteOptions = [
                [ScratchBlocks.Msg.SENSING_OF_XPOSITION, 'x position'],
                [ScratchBlocks.Msg.SENSING_OF_YPOSITION, 'y position'],
                [ScratchBlocks.Msg.SENSING_OF_DIRECTION, 'direction'],
                [ScratchBlocks.Msg.SENSING_OF_COSTUMENUMBER, 'costume #'],
                [ScratchBlocks.Msg.SENSING_OF_COSTUMENAME, 'costume name'],
                [ScratchBlocks.Msg.SENSING_OF_SIZE, 'size'],
                [ScratchBlocks.Msg.SENSING_OF_VOLUME, 'volume']
            ];
            if (vm.editingTarget) {
                let lookupBlocks = vm.editingTarget.blocks;
                let sensingOfBlock = lookupBlocks.getBlock(blockId);

                // The block doesn't exist, but should be in the flyout. Look there.
                if (!sensingOfBlock) {
                    sensingOfBlock = vm.runtime.flyoutBlocks.getBlock(blockId) || defaultSensingOfBlock;
                    // If we still don't have a block, just return an empty list . This happens during
                    // scratch blocks construction.
                    if (!sensingOfBlock) {
                        return [['', '']];
                    }
                    // The block was in the flyout so look up future block info there.
                    lookupBlocks = vm.runtime.flyoutBlocks;
                }
                const sort = function (options) {
                    options.sort(ScratchBlocks.scratchBlocksUtils.compareStrings);
                };
                // Get all the stage variables (no lists) so we can add them to menu when the stage is selected.
                const stageVariableOptions = vm.runtime.getTargetForStage().getAllVariableNamesInScopeByType('');
                sort(stageVariableOptions);
                const stageVariableMenuItems = stageVariableOptions.map(variable => [variable, variable]);
                if (sensingOfBlock.inputs.OBJECT.shadow !== sensingOfBlock.inputs.OBJECT.block) {
                    // There's a block dropped on top of the menu. It'd be nice to evaluate it and
                    // return the correct list, but that is tricky. Scratch2 just returns stage options
                    // so just do that here too.
                    return stageOptions.concat(stageVariableMenuItems);
                }
                const menuBlock = lookupBlocks.getBlock(sensingOfBlock.inputs.OBJECT.shadow);
                const selectedItem = menuBlock.fields.OBJECT.value;
                if (selectedItem === '_stage_') {
                    return stageOptions.concat(stageVariableMenuItems);
                }
                // Get all the local variables (no lists) and add them to the menu.
                const target = vm.runtime.getSpriteTargetByName(selectedItem);
                let spriteVariableOptions = [];
                // The target should exist, but there are ways for it not to (e.g. #4203).
                if (target) {
                    spriteVariableOptions = target.getAllVariableNamesInScopeByType('', true);
                    sort(spriteVariableOptions);
                }
                const spriteVariableMenuItems = spriteVariableOptions.map(variable => [variable, variable]);
                return spriteOptions.concat(spriteVariableMenuItems);
            }
            return [['', '']];
        };

        const json = jsonForSensingMenus(menuFn);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.sensing_distancetomenu.init = function () {
        const mouse = ScratchBlocks.ScratchMsgs.translate('SENSING_DISTANCETO_POINTER', 'mouse-pointer');
        const json = jsonForMenuBlock('DISTANCETOMENU', spriteMenu, sensingColors, [
            [mouse, '_mouse_']
        ]);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.sensing_touchingobjectmenu.init = function () {
        const mouse = ScratchBlocks.ScratchMsgs.translate('SENSING_TOUCHINGOBJECT_POINTER', 'mouse-pointer');
        const edge = ScratchBlocks.ScratchMsgs.translate('SENSING_TOUCHINGOBJECT_EDGE', 'edge');
        const json = jsonForMenuBlock('TOUCHINGOBJECTMENU', spriteMenu, sensingColors, [
            [mouse, '_mouse_'],
            [edge, '_edge_']
        ]);
        this.jsonInit(json);
    };

    ScratchBlocks.Blocks.control_create_clone_of_menu.init = function () {
        const json = jsonForMenuBlock('CLONE_OPTION', cloneMenu, controlColors, []);
        this.jsonInit(json);
    };

    // TurboScratch's own block: "create clone of [ v] with costume [ v] at x: () y: ()".
    // scratch-blocks doesn't have it, so it's defined here. Its inputs reuse the menus of
    // "create clone of" and "switch costume to", so renaming a sprite or costume updates it
    // like those blocks. What it does is in lib/tsc-blocks/clone-with.js.
    ScratchBlocks.Blocks.control_create_clone_with = {
        init: function () {
            this.jsonInit({
                message0: ScratchBlocks.ScratchMsgs.translate(
                    'TSC_CONTROL_CREATECLONEWITH',
                    'create clone of %1 with costume %2 at x: %3 y: %4'
                ),
                args0: [
                    {
                        type: 'input_value',
                        name: 'CLONE_OPTION'
                    },
                    {
                        type: 'input_value',
                        name: 'COSTUME'
                    },
                    {
                        type: 'input_value',
                        name: 'X'
                    },
                    {
                        type: 'input_value',
                        name: 'Y'
                    }
                ],
                category: ScratchBlocks.Categories.control,
                // Same colours (and theme) and shape as "create clone of".
                extensions: ['colours_control', 'shape_statement']
            });
        }
    };

    const {translate} = ScratchBlocks.ScratchMsgs;

    const valueInput = name => ({type: 'input_value', name});
    const booleanInput = name => ({type: 'input_value', name, check: 'Boolean'});
    const statementInput = name => ({type: 'input_statement', name});

    // The rest of TurboScratch's own blocks. What they do is in lib/tsc-blocks. The texts are
    // looked up when a block is made, because the language can change while the editor is open.
    // The "colours_..." extensions follow the theme.

    ScratchBlocks.Blocks[IF_ELSE_IF_ELSE_OPCODE] = {
        init: function () {
            this.jsonInit({
                // "if" and "else" are Scratch's own texts, so they're translated already.
                message0: ScratchBlocks.Msg.CONTROL_IF,
                args0: [booleanInput('CONDITION')],
                message1: '%1',
                args1: [statementInput('SUBSTACK')],
                message2: translate('TSC_CONTROL_ELSEIF', 'else if %1 then'),
                args2: [booleanInput('CONDITION2')],
                message3: '%1',
                args3: [statementInput('SUBSTACK2')],
                message4: ScratchBlocks.Msg.CONTROL_ELSE,
                message5: '%1',
                args5: [statementInput('SUBSTACK3')],
                category: ScratchBlocks.Categories.control,
                extensions: ['colours_control', 'shape_statement']
            });
        }
    };

    ScratchBlocks.Blocks[WAIT_UNTIL_OR_SECONDS_OPCODE] = {
        init: function () {
            this.jsonInit({
                message0: translate('TSC_CONTROL_WAITUNTILORSECONDS', 'wait until %1 or %2 seconds'),
                args0: [booleanInput('CONDITION'), valueInput('DURATION')],
                category: ScratchBlocks.Categories.control,
                extensions: ['colours_control', 'shape_statement']
            });
        }
    };

    // These two reuse the sprite menu of "create clone of", so renaming a sprite updates them.
    ScratchBlocks.Blocks[DELETE_CLONES_OF_OPCODE] = {
        init: function () {
            this.jsonInit({
                message0: translate('TSC_CONTROL_DELETECLONESOF', 'delete all clones of %1'),
                args0: [valueInput('CLONE_OPTION')],
                category: ScratchBlocks.Categories.control,
                extensions: ['colours_control', 'shape_statement']
            });
        }
    };

    ScratchBlocks.Blocks[NUMBER_OF_CLONES_OF_OPCODE] = {
        init: function () {
            this.jsonInit({
                message0: translate('TSC_CONTROL_NUMBEROFCLONESOF', 'number of clones of %1'),
                args0: [valueInput('CLONE_OPTION')],
                category: ScratchBlocks.Categories.control,
                extensions: ['colours_control', 'output_number']
            });
        }
    };

    /**
     * Scratch's hidden "for each [variable] in ( )" makes up a new variable every time it's
     * in the palette, so a project would fill up with i, j, k, m... Always start with "i":
     * the project's own "i" if there is one, or else one that's made when the block is
     * dragged out.
     * @param {Blockly.Block} block a "for each" in the palette
     */
    const chooseForEachVariable = function (block) {
        const workspace = block.workspace;
        // Another sprite can have an "i" for that sprite only. The VM refuses to make a
        // second one for all sprites, so use the next name then. The workspace knows all
        // other variables, and knows it sooner than the VM when one is deleted.
        const isTaken = variableName => vm.runtime.targets.some(target => (
            target.isOriginal && !target.isStage && target !== vm.editingTarget &&
            target.lookupVariableByNameAndType(variableName, '', true)
        ));
        let name = 'i';
        for (let i = 2; !workspace.getVariable(name, '') && isTaken(name); i++) {
            name = `i${i}`;
        }
        // The same id on every computer. In a room, each palette has its own "i" that isn't made
        // yet, and Blockly uses the id from there when the other person's loop arrives: random
        // ids would give everybody a different variable. A renamed "i" keeps its id.
        let id = `tsc-for-each-${name}`;
        for (let i = 2; !workspace.getVariable(name, '') && workspace.getVariableById(id); i++) {
            id = `tsc-for-each-${name}-${i}`;
        }
        const variable = ScratchBlocks.Variables.getOrCreateVariablePackage(workspace, id, name, '');
        // Filling the palette isn't an edit.
        ScratchBlocks.Events.disable();
        try {
            block.getField('VARIABLE').setValue(variable.getId());
        } finally {
            ScratchBlocks.Events.enable();
        }
    };

    /**
     * Dragging "for each [i v]" out of the palette can make the variable "i". The palette is
     * never redrawn during a drag, so without this you couldn't find "i" under Variables.
     * @param {Blockly.Workspace} workspace the script area
     */
    const showNewVariableAfterDrag = function (workspace) {
        const before = workspace.getAllVariables().length;
        const check = () => {
            // The editor was closed.
            if (!workspace.toolbox_) return;
            if (workspace.currentGesture_) {
                setTimeout(check, 100);
            } else if (workspace.getAllVariables().length > before) {
                workspace.refreshToolboxSelection_();
            }
        };
        setTimeout(check, 100);
    };

    /**
     * Deleting a variable deletes the blocks that use it. For "for each [i v]" that was the loop
     * with everything in it, often without a question. So first take the blocks inside out of the
     * loop, to where the loop is.
     * @param {Blockly.Block} loop a "for each"
     */
    const takeOutOfLoop = function (loop) {
        const inside = loop.getInputTargetBlock('SUBSTACK');
        if (!inside) return;
        const before = loop.previousConnection.targetConnection;
        inside.unplug();
        if (before) {
            loop.unplug();
            before.connect(inside.previousConnection);
        }
        const last = inside.lastConnectionInStack();
        // "forever" and "stop all" have nothing under them. Then the rest stays separate.
        if (last) last.connect(loop.previousConnection);
    };

    const variableMap = ScratchBlocks.VariableMap.prototype;
    if (!variableMap.tscKeepsLoopBlocks) {
        variableMap.tscKeepsLoopBlocks = true;
        const deleteVariableInternal = variableMap.deleteVariableInternal_;
        variableMap.deleteVariableInternal_ = function (variable, uses) {
            // One group, so one undo brings everything back.
            const group = ScratchBlocks.Events.getGroup();
            if (!group) ScratchBlocks.Events.setGroup(true);
            try {
                uses.filter(block => block.type === 'control_for_each').forEach(takeOutOfLoop);
                deleteVariableInternal.call(this, variable, uses);
            } finally {
                if (!group) ScratchBlocks.Events.setGroup(false);
            }
        };
    }

    ScratchBlocks.Blocks.control_for_each.init = function () {
        this.jsonInit({
            message0: ScratchBlocks.Msg.CONTROL_FOREACH,
            args0: [{type: 'field_variable', name: 'VARIABLE'}, valueInput('VALUE')],
            message1: '%1',
            args1: [statementInput('SUBSTACK')],
            category: ScratchBlocks.Categories.control,
            extensions: ['colours_control', 'shape_statement']
        });
        if (this.workspace.isFlyout) {
            chooseForEachVariable(this);
        } else if (this.workspace.currentGesture_) {
            showNewVariableAfterDrag(this.workspace);
        }
    };

    ScratchBlocks.Blocks[GO_IN_FRONT_OF_OPCODE] = {
        init: function () {
            this.jsonInit({
                message0: translate('TSC_LOOKS_GOINFRONTOF', 'go in front of %1'),
                args0: [valueInput('TO')],
                category: ScratchBlocks.Categories.looks,
                extensions: ['colours_looks', 'shape_statement']
            });
        }
    };

    ScratchBlocks.Blocks[GO_IN_FRONT_OF_MENU_OPCODE] = {
        init: function () {
            // The menu's field has the same name as in "go to [ v]", which makes the VM update
            // it when a sprite is renamed.
            this.jsonInit(jsonForMenuBlock('TO', () => {
                const sprites = spriteMenu();
                return sprites.length > 0 ? sprites : [['', '']];
            }, looksColors, []));
        }
    };

    ScratchBlocks.Blocks[LAYER_OPCODE] = {
        init: function () {
            this.jsonInit({
                message0: translate('TSC_LOOKS_LAYER', 'layer'),
                category: ScratchBlocks.Categories.looks,
                extensions: ['colours_looks', 'output_number']
            });
        }
    };

    /**
     * @param {string} opcode the block's opcode
     * @param {string} textId id for translating the text
     * @param {string} text the English text
     * @param {Array<object>} args the block's inputs
     * @param {'output_boolean'|'output_number'|'output_string'} output the block's shape
     */
    const defineOperator = function (opcode, textId, text, args, output) {
        ScratchBlocks.Blocks[opcode] = {
            init: function () {
                this.jsonInit({
                    message0: translate(textId, text),
                    args0: args,
                    category: ScratchBlocks.Categories.operators,
                    extensions: ['colours_operators', output]
                });
            }
        };
    };

    const twoOperands = [valueInput('OPERAND1'), valueInput('OPERAND2')];
    defineOperator(LESS_OR_EQUAL_OPCODE, 'TSC_OPERATORS_LESSOREQUAL', '%1 <= %2', twoOperands, 'output_boolean');
    defineOperator(GREATER_OR_EQUAL_OPCODE, 'TSC_OPERATORS_GREATEROREQUAL', '%1 >= %2', twoOperands, 'output_boolean');
    defineOperator(NOT_EQUAL_OPCODE, 'TSC_OPERATORS_NOTEQUAL', '%1 != %2', twoOperands, 'output_boolean');
    defineOperator(KEEP_BETWEEN_OPCODE, 'TSC_OPERATORS_KEEPBETWEEN', 'keep %1 between %2 and %3',
        [valueInput('NUM'), valueInput('FROM'), valueInput('TO')], 'output_number');
    defineOperator(POWER_OPCODE, 'TSC_OPERATORS_POWER', '%1 to the power of %2',
        [valueInput('NUM1'), valueInput('NUM2')], 'output_number');
    defineOperator(REPLACE_TEXT_OPCODE, 'TSC_OPERATORS_REPLACETEXT', 'replace %1 with %2 in %3',
        [valueInput('FIND'), valueInput('REPLACEMENT'), valueInput('TEXT')], 'output_string');
    defineOperator(LETTERS_OF_OPCODE, 'TSC_OPERATORS_LETTERSOF', 'letters %1 to %2 of %3',
        [valueInput('FROM'), valueInput('TO'), valueInput('STRING')], 'output_string');
    defineOperator(IF_THEN_ELSE_OPCODE, 'TSC_OPERATORS_IFTHENELSE', 'if %1 then %2 else %3',
        [booleanInput('CONDITION'), valueInput('THEN'), valueInput('ELSE')], 'output_string');

    ScratchBlocks.VerticalFlyout.getCheckboxState = function (blockId) {
        const monitoredBlock = vm.runtime.monitorBlocks._blocks[blockId];
        return monitoredBlock ? monitoredBlock.isMonitored : false;
    };

    ScratchBlocks.FlyoutExtensionCategoryHeader.getExtensionState = function (extensionId) {
        if (vm.getPeripheralIsConnected(extensionId)) {
            return ScratchBlocks.StatusButtonState.READY;
        }
        return ScratchBlocks.StatusButtonState.NOT_READY;
    };

    ScratchBlocks.FieldNote.playNote_ = function (noteNum, extensionId) {
        vm.runtime.emit('PLAY_NOTE', noteNum, extensionId);
    };

    // Use a collator's compare instead of localeCompare which internally
    // creates a collator. Using this is a lot faster in browsers that create a
    // collator for every localeCompare call.
    const collator = new Intl.Collator([], {
        sensitivity: 'base',
        numeric: true
    });
    ScratchBlocks.scratchBlocksUtils.compareStrings = function (str1, str2) {
        return collator.compare(str1, str2);
    };

    // Blocks wants to know if 3D CSS transforms are supported. The cross
    // section of browsers Scratch supports and browsers that support 3D CSS
    // transforms will make the return always true.
    //
    // Shortcutting to true lets us skip an expensive style recalculation when
    // first loading the Scratch editor.
    ScratchBlocks.utils.is3dSupported = function () {
        return true;
    };

    return ScratchBlocks;
}
