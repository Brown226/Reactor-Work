-- Reactor：把内置的 11 个工程软件连接器灌进服务端。
--
-- 背景：000101 把工程连接器改成服务端下发，客户端 registry.ts 在 12-06 又改成
-- 「服务端给了清单就严格照做」。但内置那 11 个（BIMBase/PKPM + 9 个桌面软件）
-- 从未被搬进 connectors 表，结果所有已登录用户凭空少掉 9 个连接器，
-- 只剩两个硬编码在客户端代码里的建模内核。
--
-- 这 11 条配置与 packages/services/src/engineering/mcp-link/registry.ts 的
-- COM_SERVER_SPECS / LOCAL_API_SERVER_SPECS / MODELING_CORE_SPECS 逐字段一致，
-- 搬过来之后服务端成为唯一权威，客户端内置那份退化为「未登录/断网兜底」。
--
-- 为什么用迁移而不是管理台手工建：ProgID 与环境变量名一个字母错就连不上，
-- 手工抄 11 遍必然出错；而且新部署环境也需要这 11 条，迁移能自动带上。
--
-- 授权口径与技能/插件一致：默认全员可见（all_users），管理员之后可在
-- 管理台「连接器 → 可用范围」按分组/角色/用户收窄。

-- 本机工程软件没有远端地址与认证，local_spec 承载发现规则。
-- owner_user_id 与 granted_by_user_id 都必须指向真实用户，取最早的管理员；
-- 库中尚无管理员时整段跳过，避免空库升级失败（后续可由管理员手工建）。
DO $$
DECLARE
    admin_id uuid;
    seed record;
    connector_id uuid;
BEGIN
    SELECT id INTO admin_id
    FROM users
    WHERE role = 'admin' AND deleted_at IS NULL
    ORDER BY created_at, id
    LIMIT 1;

    IF admin_id IS NULL THEN
        RAISE NOTICE '跳过内置工程连接器导入：库中没有管理员账号';
        RETURN;
    END IF;

    FOR seed IN
        SELECT * FROM (VALUES
            ('BIMBase / PlantS', 'BIMBase / PlantS',
             '{"server":"bimbase","productName":"BIMBase / PlantS","exeName":"BIMBase.exe","bridge":"mcp","skillDir":"PlantS-Link","featurePaths":["PlantSPythonEnv"],"exeEnvVars":["BIMBASE_EXE_PATH","PLANTS_EXE_PATH"],"rootEnvVars":["BIMBASE_HOME","BIMBASE_ROOT","PLANTS_HOME","PLANTS_ROOT"],"hint":"用 PlantS 建一段管道并导出模型。"}'::jsonb),
            ('PKPM（建模内核）', 'PKPM（建模内核）',
             '{"server":"pkpmmcp","productName":"PKPM（建模内核）","exeName":"BIMBase.exe","bridge":"mcp","skillDir":"PKPM-Link","featurePaths":["PlantSPythonEnv"],"exeEnvVars":["BIMBASE_EXE_PATH","PLANTS_EXE_PATH"],"rootEnvVars":["BIMBASE_HOME","BIMBASE_ROOT","PLANTS_HOME","PLANTS_ROOT"],"hint":"建一层框架并计算配筋。"}'::jsonb),
            ('SAP2000', 'SAP2000',
             '{"server":"sap2000","productName":"SAP2000","exeName":"SAP2000.exe","progId":"CSI.SAP2000.API.SapObject","bridge":"com","catalogId":"sap2000","hint":"建一个三层框架并跑模态分析。"}'::jsonb),
            ('ETABS', 'ETABS',
             '{"server":"etabs","productName":"ETABS","exeName":"ETABS.exe","progId":"CSI.ETABS.API.ETABSObject","bridge":"com","catalogId":"etabs","hint":"按规范定义荷载工况并输出楼层剪力。"}'::jsonb),
            ('AutoCAD', 'AutoCAD',
             '{"server":"autocad","productName":"AutoCAD","exeName":"acad.exe","progId":"AutoCAD.Application","bridge":"com","catalogId":"autocad","hint":"把图纸里墙体所在的图层统一改名。"}'::jsonb),
            ('Rhino', 'Rhino',
             '{"server":"rhino","productName":"Rhino","exeName":"Rhino.exe","progId":"Rhino.Application","bridge":"com","catalogId":"rhino","hint":"用 RhinoScript 生成一版参数化曲面。"}'::jsonb),
            ('Tekla Structures', 'Tekla Structures',
             '{"server":"tekla","productName":"Tekla Structures","exeName":"TeklaStructures.exe","bridge":"dotnet","catalogId":"tekla","exeEnvVars":["TEKLA_EXE_PATH"],"rootEnvVars":["TEKLA_HOME","TEKLA_ROOT"],"note":"只复用已运行且已打开模型的实例，不自动启动；API 为 .NET 程序集（Tekla.Structures），经 Python CLR 调用。","hint":"创建一个 H400×200 的梁柱节点。"}'::jsonb),
            ('MIDAS Civil/Gen NX', 'MIDAS Civil/Gen NX',
             '{"server":"midas","productName":"MIDAS Civil/Gen NX","exeName":"MidasCivil.exe","bridge":"http","catalogId":"midas","exeEnvVars":["MIDAS_EXE_PATH"],"rootEnvVars":["MIDAS_HOME","MIDAS_ROOT"],"note":"MIDAS 走本地 HTTP API：在软件内「工具 → API → API Settings」配置 Base URL 与 MAPI-Key，连接由 Python 侧完成，不需要端口反查。","hint":"查一下当前模型的单位设置。"}'::jsonb),
            ('SketchUp', 'SketchUp',
             '{"server":"sketchup","productName":"SketchUp","exeName":"SketchUp.exe","bridge":"ruby","catalogId":"sketchup","exeEnvVars":["SKETCHUP_EXE_PATH"],"rootEnvVars":["SKETCHUP_HOME","SKETCHUP_ROOT"],"note":"经 SketchUp 内插件桥调用 Ruby API；首次连接会自动安装插件，已开着的 SketchUp 需重启一次才连得上。","hint":"按尺寸批量生成一组家具组件。"}'::jsonb),
            ('STAAD.Pro', 'STAAD.Pro',
             '{"server":"staadpro","productName":"STAAD.Pro","exeName":"STAADPro.exe","bridge":"com","catalogId":"staadpro","exeEnvVars":["STAADPRO_EXE_PATH"],"rootEnvVars":["STAADPRO_HOME","STAADPRO_ROOT"],"note":"经 OpenSTAAD COM（openstaadpy）调用；只挂接已运行并打开模型的实例，不自动启动、不代开文件。","hint":"建一个钢框架并做承载力验算。"}'::jsonb),
            ('Abaqus', 'Abaqus',
             '{"server":"abaqus","productName":"Abaqus","exeName":"abaqus.exe","bridge":"python","catalogId":"abaqus","exeEnvVars":["ABAQUS_EXE_PATH"],"rootEnvVars":["ABAQUS_HOME","ABAQUS_ROOT"],"note":"通过 Abaqus 自带 Python 连接；启动器随版本改名（如 abq2024.exe），建议用 exePath 或 ABAQUS_EXE_PATH 指定。","hint":"提交一个静力作业并提取最大应力。"}'::jsonb)
        ) AS t(name, description, spec)
    LOOP
        -- 同名已存在则跳过：管理员手工建过的条目以他的配置为准。
        CONTINUE WHEN EXISTS (
            SELECT 1 FROM connectors
            WHERE lower(name) = lower(seed.name)
              AND transport = 'local'
              AND deleted_at IS NULL
        );

        INSERT INTO connectors (
            ownership_type, owner_user_id, name, description, url,
            authorization_mode, authorization_method, enabled,
            transport, local_spec
        ) VALUES (
            'system', admin_id, seed.name, seed.description, '',
            'none', NULL, TRUE,
            'local', seed.spec
        )
        RETURNING id INTO connector_id;

        -- 默认全员可见，与技能/插件的初始授权一致；之后可在管理台收窄。
        INSERT INTO resource_access_grants (
            resource_type, resource_id, all_users, access_level,
            usage_requirement, granted_by_user_id
        ) VALUES (
            'connector', connector_id, TRUE, 'read_only',
            'optional', admin_id
        )
        ON CONFLICT (resource_type, resource_id) WHERE all_users DO NOTHING;
    END LOOP;
END $$;
